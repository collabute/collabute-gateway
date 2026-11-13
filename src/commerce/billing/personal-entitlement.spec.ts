import { HttpException } from '@nestjs/common';
import { PLAN_LIMITS, type PersonalTier } from './billing.types';
import {
  assertPersonalGate,
  computeUserEntitlement,
  estimateTtsSeconds,
  estimateVoiceTurnSeconds,
  personalGateDenial,
  resolveUsagePeriod,
  splitObveeSeconds,
  type PersonalBillingRow,
  type PersonalUsageRow,
} from './personal-entitlement';

const NOW = new Date('2026-11-15T12:00:00.000Z');
const MONTH = { start: new Date('2026-11-01T00:00:00.000Z'), end: new Date('2026-12-01T00:00:00.000Z') };

function billing(overrides: Partial<PersonalBillingRow> = {}): PersonalBillingRow {
  return {
    stripeSubscriptionId: null,
    status: null,
    currentTier: 'free',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialUsedAt: null,
    trialEndsAt: null,
    compTier: null,
    compUntil: null,
    ...overrides,
  };
}

function subscribed(tier: PersonalTier, overrides: Partial<PersonalBillingRow> = {}) {
  return billing({
    stripeSubscriptionId: 'sub_1',
    status: 'active',
    currentTier: tier,
    currentPeriodEnd: MONTH.end,
    ...overrides,
  });
}

function usage(overrides: Partial<PersonalUsageRow> = {}): PersonalUsageRow {
  return {
    meetingsUsed: 0,
    aiActionsUsed: 0,
    obveeSecondsUsed: 0,
    captureMinutesUsed: 0,
    periodStart: MONTH.start,
    periodEnd: MONTH.end,
    ...overrides,
  };
}

function entitlement(
  row: PersonalBillingRow | null,
  usageRow: PersonalUsageRow | null = null,
  creditSeconds = 0,
) {
  return computeUserEntitlement({ billing: row, usage: usageRow, creditSeconds, now: NOW });
}

describe('PLAN_LIMITS', () => {
  it('defines the four flat personal plans', () => {
    expect(PLAN_LIMITS).toEqual({
      free: {
        priceCents: 0,
        meetingsPerMonth: 0,
        obveeIncludedSeconds: 0,
        aiActionsPerMonth: 100,
        canBuyObveeCredits: false,
        trialEligible: false,
      },
      lite: {
        priceCents: 900,
        meetingsPerMonth: 10,
        obveeIncludedSeconds: 0,
        aiActionsPerMonth: null,
        canBuyObveeCredits: false,
        trialEligible: true,
      },
      pro: {
        priceCents: 2900,
        meetingsPerMonth: 100,
        obveeIncludedSeconds: 6000,
        aiActionsPerMonth: null,
        canBuyObveeCredits: true,
        trialEligible: true,
      },
      ultra: {
        priceCents: 9900,
        meetingsPerMonth: null,
        obveeIncludedSeconds: 12000,
        aiActionsPerMonth: null,
        canBuyObveeCredits: true,
        trialEligible: false,
      },
    });
  });
});

describe('computeUserEntitlement gates per tier', () => {
  it.each([
    ['free', null, { meetings: false, obvee: false, ai: true, premium: false, reason: 'PLAN_REQUIRED_LITE' }],
    ['lite', subscribed('lite'), { meetings: true, obvee: false, ai: true, premium: true, reason: 'PLAN_REQUIRED_PRO' }],
    ['pro', subscribed('pro'), { meetings: true, obvee: true, ai: true, premium: true, reason: undefined }],
    ['ultra', subscribed('ultra'), { meetings: true, obvee: true, ai: true, premium: true, reason: undefined }],
  ] as const)('%s', (_tier, row, expected) => {
    const result = entitlement(row);
    expect(result.gates).toEqual({
      canDictate: true,
      canTranscribeMeetings: expected.meetings,
      canUseObvee: expected.obvee,
      canUseAI: expected.ai,
      canUsePremiumIntegrations: expected.premium,
      ...(expected.reason ? { reason: expected.reason } : {}),
    });
  });

  it('returns exactly the documented shape', () => {
    const result = entitlement(subscribed('pro'), usage({ meetingsUsed: 3, obveeSecondsUsed: 60 }), 600);
    expect(result).toEqual({
      billingModel: 'personal_v2',
      tier: 'pro',
      status: 'active',
      currentPeriodEnd: MONTH.end.toISOString(),
      cancelAtPeriodEnd: false,
      compUntil: null,
      trial: {
        available: false,
        active: false,
        endsAt: null,
        priceCents: 200,
        days: 7,
        eligibleTiers: ['lite', 'pro'],
      },
      usagePeriod: { start: MONTH.start.toISOString(), end: MONTH.end.toISOString() },
      meetings: { included: 100, used: 3 },
      obvee: { includedSeconds: 6000, usedSeconds: 60, creditSeconds: 600 },
      aiActions: { included: null, used: 0 },
      gates: {
        canDictate: true,
        canTranscribeMeetings: true,
        canUseObvee: true,
        canUseAI: true,
        canUsePremiumIntegrations: true,
      },
    });
  });

  it('keeps the free AI quota at 100 actions a month', () => {
    expect(entitlement(null, usage({ aiActionsUsed: 99 })).gates.canUseAI).toBe(true);
    const exhausted = entitlement(null, usage({ aiActionsUsed: 100 }));
    expect(exhausted.gates.canUseAI).toBe(false);
    expect(exhausted.gates.reason).toBe('FREE_QUOTA_EXCEEDED');
    expect(entitlement(subscribed('lite'), usage({ aiActionsUsed: 5000 })).gates.canUseAI).toBe(true);
  });

  it('treats a canceled subscription as free', () => {
    const result = entitlement(billing({ status: 'canceled', currentTier: 'pro' }));
    expect(result.tier).toBe('free');
  });
});

describe('comp tier', () => {
  it('counts an active comp as that tier', () => {
    const result = entitlement(
      billing({ compTier: 'pro', compUntil: new Date('2026-12-15T00:00:00.000Z') }),
    );
    expect(result.tier).toBe('pro');
    expect(result.compUntil).toBe('2026-12-15T00:00:00.000Z');
    expect(result.gates.canUseObvee).toBe(true);
  });

  it('ignores an expired comp', () => {
    const result = entitlement(
      billing({ compTier: 'pro', compUntil: new Date('2026-11-01T00:00:00.000Z') }),
    );
    expect(result.tier).toBe('free');
    expect(result.compUntil).toBeNull();
  });

  it('never lowers a higher paid tier', () => {
    const result = entitlement(
      subscribed('ultra', { compTier: 'pro', compUntil: new Date('2027-01-01T00:00:00.000Z') }),
    );
    expect(result.tier).toBe('ultra');
  });
});

describe('lifetime tier (AppSumo)', () => {
  it.each([
    ['lite', 10, 0],
    ['pro', 100, 6_000],
    ['ultra', null, 12_000],
  ] as const)('grants %s limits with no subscription and no expiry', (tier, meetings, obveeSeconds) => {
    const result = entitlement(billing({ lifetimeTier: tier }));
    expect(result.tier).toBe(tier);
    expect(result.meetings.included).toBe(meetings);
    expect(result.obvee.includedSeconds).toBe(obveeSeconds);
    expect(result.gates.canDictate).toBe(true);
    expect(result.gates.canTranscribeMeetings).toBe(true);
    expect(result.gates.canUseObvee).toBe(tier !== 'lite');
    expect(result.compUntil).toBeNull();
  });

  it('takes the higher of a lifetime grant, a paid plan, and a comp', () => {
    expect(entitlement(subscribed('ultra', { lifetimeTier: 'lite' })).tier).toBe('ultra');
    expect(entitlement(subscribed('lite', { lifetimeTier: 'pro' })).tier).toBe('pro');
    const ultraComp = { compTier: 'ultra', compUntil: new Date('2027-01-01T00:00:00.000Z') };
    expect(entitlement(billing({ lifetimeTier: 'lite', ...ultraComp })).tier).toBe('ultra');
    const expiredComp = { compTier: 'pro', compUntil: new Date('2026-11-01T00:00:00.000Z') };
    expect(entitlement(billing({ lifetimeTier: 'pro', ...expiredComp })).tier).toBe('pro');
  });

  it('is free again once the grant is removed', () => {
    expect(entitlement(billing({ lifetimeTier: null })).tier).toBe('free');
  });
});

describe('past due', () => {
  it.each(['past_due', 'unpaid'])('%s blocks everything except dictation', (status) => {
    const result = entitlement(subscribed('ultra', { status }));
    expect(result.tier).toBe('ultra');
    expect(result.gates).toEqual({
      canDictate: true,
      canTranscribeMeetings: false,
      canUseObvee: false,
      canUseAI: false,
      canUsePremiumIntegrations: false,
      reason: 'PAST_DUE',
    });
    expect(personalGateDenial(result, 'canTranscribeMeetings')).toEqual({
      status: 402,
      body: expect.objectContaining({ code: 'PAST_DUE' }),
    });
    expect(personalGateDenial(result, 'canDictate')).toBeNull();
  });
});

describe('meeting limits', () => {
  it.each([
    ['lite', 10],
    ['pro', 100],
  ] as const)('%s allows %i meetings per period', (tier, limit) => {
    expect(entitlement(subscribed(tier), usage({ meetingsUsed: limit - 1 })).gates.canTranscribeMeetings).toBe(true);
    const atLimit = entitlement(subscribed(tier), usage({ meetingsUsed: limit }));
    expect(atLimit.gates.canTranscribeMeetings).toBe(false);
    expect(atLimit.gates.reason).toBe('MEETING_LIMIT_REACHED');
    const denial = personalGateDenial(atLimit, 'canTranscribeMeetings');
    expect(denial?.status).toBe(402);
    expect(denial?.body.code).toBe('MEETING_LIMIT_REACHED');
    expect(denial?.body.message).toContain('meeting limit');
  });

  it('ultra is unlimited', () => {
    const result = entitlement(subscribed('ultra'), usage({ meetingsUsed: 100_000 }));
    expect(result.meetings).toEqual({ included: null, used: 100_000 });
    expect(result.gates.canTranscribeMeetings).toBe(true);
  });

  it('free needs Lite (403)', () => {
    const denial = personalGateDenial(entitlement(null), 'canTranscribeMeetings');
    expect(denial).toEqual({
      status: 403,
      body: {
        code: 'PLAN_REQUIRED_LITE',
        message: expect.stringContaining('Lite plan'),
        requiredTier: 'lite',
      },
    });
  });

  it('counts usage from another period as zero', () => {
    const stale = usage({
      meetingsUsed: 10,
      periodStart: new Date('2026-10-01T00:00:00.000Z'),
      periodEnd: new Date('2026-11-01T00:00:00.000Z'),
    });
    expect(entitlement(subscribed('lite'), stale).meetings.used).toBe(0);
  });
});

describe('Obvee minutes', () => {
  it('uses included seconds, then credits, then returns 402', () => {
    const withIncluded = entitlement(subscribed('pro'), usage({ obveeSecondsUsed: 5999 }));
    expect(withIncluded.gates.canUseObvee).toBe(true);

    const onCredits = entitlement(subscribed('pro'), usage({ obveeSecondsUsed: 6000 }), 30);
    expect(onCredits.gates.canUseObvee).toBe(true);

    const exhausted = entitlement(subscribed('pro'), usage({ obveeSecondsUsed: 6000 }), 0);
    expect(exhausted.gates.canUseObvee).toBe(false);
    expect(exhausted.gates.reason).toBe('OBVEE_MINUTES_EXHAUSTED');
    expect(personalGateDenial(exhausted, 'canUseObvee')).toEqual({
      status: 402,
      body: {
        code: 'OBVEE_MINUTES_EXHAUSTED',
        message: expect.stringContaining('Obvee minutes'),
        obvee: { includedLeftSeconds: 0, creditSeconds: 0 },
      },
    });
  });

  it('needs Pro on Lite even with leftover credits (403)', () => {
    const result = entitlement(subscribed('lite'), null, 600);
    expect(result.gates.canUseObvee).toBe(false);
    const denial = personalGateDenial(result, 'canUseObvee');
    expect(denial?.status).toBe(403);
    expect(denial?.body).toMatchObject({ code: 'PLAN_REQUIRED_PRO', requiredTier: 'pro' });
    expect(denial?.body.message).toContain('the Pro plan');
  });

  it('splits an event across included seconds and credits', () => {
    expect(
      splitObveeSeconds({ seconds: 100, includedSeconds: 6000, usedSecondsBefore: 5950, creditSeconds: 600 }),
    ).toEqual({ fromIncluded: 50, fromCredits: 50, uncovered: 0 });
    expect(
      splitObveeSeconds({ seconds: 100, includedSeconds: 6000, usedSecondsBefore: 6000, creditSeconds: 30 }),
    ).toEqual({ fromIncluded: 0, fromCredits: 30, uncovered: 70 });
    expect(
      splitObveeSeconds({ seconds: 10, includedSeconds: 0, usedSecondsBefore: 0, creditSeconds: 0 }),
    ).toEqual({ fromIncluded: 0, fromCredits: 0, uncovered: 10 });
  });
});

describe('gate error copy', () => {
  it('never mentions workspaces or team plans', () => {
    const cases = [
      personalGateDenial(entitlement(null), 'canTranscribeMeetings'),
      personalGateDenial(entitlement(null), 'canUsePremiumIntegrations'),
      personalGateDenial(entitlement(null, usage({ aiActionsUsed: 100 })), 'canUseAI'),
      personalGateDenial(entitlement(subscribed('lite')), 'canUseObvee'),
      personalGateDenial(entitlement(subscribed('pro'), usage({ obveeSecondsUsed: 6000 })), 'canUseObvee'),
      personalGateDenial(entitlement(subscribed('pro', { status: 'past_due' })), 'canUseAI'),
    ];
    for (const denial of cases) {
      expect(denial).not.toBeNull();
      expect(denial!.body.message).not.toMatch(/workspace|teams|businesses/i);
    }
  });

  it('assertPersonalGate throws an HttpException with the status and body', () => {
    try {
      assertPersonalGate(entitlement(null), 'canUsePremiumIntegrations');
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(403);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'PLAN_REQUIRED_LITE' });
    }
  });
});

describe('trial', () => {
  it('is available once, before any subscription', () => {
    expect(entitlement(null).trial.available).toBe(true);
    expect(entitlement(billing({ trialUsedAt: new Date('2026-01-01') })).trial.available).toBe(false);
    expect(entitlement(subscribed('lite')).trial.available).toBe(false);
  });

  it('reports an active trial and uses the trial window as the period', () => {
    const trialEndsAt = new Date('2026-11-20T00:00:00.000Z');
    const row = subscribed('pro', {
      status: 'trialing',
      trialEndsAt,
      trialUsedAt: new Date('2026-11-13T00:00:00.000Z'),
      currentPeriodEnd: trialEndsAt,
    });
    const result = entitlement(row);
    expect(result.trial).toMatchObject({ active: true, endsAt: trialEndsAt.toISOString(), available: false });
    expect(resolveUsagePeriod(row, NOW)).toEqual({
      start: new Date('2026-11-13T00:00:00.000Z'),
      end: trialEndsAt,
    });
  });
});

describe('usage period', () => {
  it('is the UTC calendar month without a subscription', () => {
    expect(resolveUsagePeriod(null, NOW)).toEqual(MONTH);
  });

  it('follows the Stripe period while subscribed', () => {
    const end = new Date('2026-11-20T08:00:00.000Z');
    expect(resolveUsagePeriod(subscribed('pro', { currentPeriodEnd: end }), NOW)).toEqual({
      start: new Date('2026-10-20T08:00:00.000Z'),
      end,
    });
  });

  it('rolls forward when the renewal webhook is late', () => {
    const end = new Date('2026-11-10T00:00:00.000Z');
    expect(resolveUsagePeriod(subscribed('pro', { currentPeriodEnd: end }), NOW)).toEqual({
      start: end,
      end: new Date('2026-12-10T00:00:00.000Z'),
    });
  });
});

describe('Obvee metering estimates', () => {
  it('clamps the audio duration to what the transcript could take to say', () => {
    const transcript = Array.from({ length: 30 }, () => 'word').join(' ');
    // 30 words: between 30/3.5 = 8.6 s and 30/1.5 = 20 s.
    expect(estimateVoiceTurnSeconds({ transcript, audioDurationMs: 12_000 })).toBe(12);
    expect(estimateVoiceTurnSeconds({ transcript, audioDurationMs: 600_000 })).toBe(20);
    expect(estimateVoiceTurnSeconds({ transcript, audioDurationMs: 1_000 })).toBe(9);
  });

  it('caps untranscribed audio at 120 s and defaults to 5 s', () => {
    expect(estimateVoiceTurnSeconds({ audioDurationMs: 30_000 })).toBe(30);
    expect(estimateVoiceTurnSeconds({ audioDurationMs: 900_000 })).toBe(120);
    expect(estimateVoiceTurnSeconds({})).toBe(5);
    expect(estimateVoiceTurnSeconds(null)).toBe(5);
  });

  it('estimates from the transcript alone at a typical pace', () => {
    expect(estimateVoiceTurnSeconds({ transcript: 'one two three four five' })).toBe(2);
  });

  it('bills speech at 15 characters a second', () => {
    expect(estimateTtsSeconds('x'.repeat(150))).toBe(10);
    expect(estimateTtsSeconds('hi')).toBe(1);
  });
});
