import { HttpException } from '@nestjs/common';
import {
  OBVEE_CREDIT_PACK_SECONDS,
  PERSONAL_TIER_ORDER,
  PLAN_LIMITS,
  TRIAL_DAYS_V2,
  TRIAL_ELIGIBLE_TIERS,
  TRIAL_FEE_CENTS,
  isPersonalTierAtLeast,
  normalizeLifetimeTier,
  normalizePersonalTier,
  type PersonalGateReason,
  type PersonalTier,
  type UserEntitlement,
} from './billing.types';

/**
 * Pure rules for personal plans (BILLING_V2). No I/O here: the entitlement
 * service, the session enricher and the specs all share these functions.
 */

/** Columns of `user_billing` the rules read. */
export interface PersonalBillingRow {
  stripeSubscriptionId: string | null;
  status: string | null;
  currentTier: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialUsedAt: Date | null;
  trialEndsAt: Date | null;
  compTier: string | null;
  compUntil: Date | null;
  /** Never billed and never expires (AppSumo). Optional for rows read without it. */
  lifetimeTier?: string | null;
  /** Set when a retired Lite subscription was migrated to Free. */
  liteMigratedAt?: Date | null;
}

/** Columns of `user_usage_counters` the rules read. */
export interface PersonalUsageRow {
  meetingsUsed: number;
  aiActionsUsed: number;
  obveeSecondsUsed: number;
  captureMinutesUsed: number;
  periodStart: Date;
  periodEnd: Date;
}

export interface UsagePeriod {
  start: Date;
  end: Date;
}

/** Subscription statuses that keep the paid tier (past_due/unpaid keep it but block use). */
const LIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid']);
const PAST_DUE_STATUSES = new Set(['past_due', 'unpaid']);

export function hasLiveSubscription(billing: PersonalBillingRow | null): boolean {
  return Boolean(
    billing?.stripeSubscriptionId &&
    billing.status &&
    LIVE_SUBSCRIPTION_STATUSES.has(billing.status),
  );
}

export function isPersonalPastDue(billing: PersonalBillingRow | null): boolean {
  return Boolean(billing?.status && PAST_DUE_STATUSES.has(billing.status));
}

export function activeCompTier(billing: PersonalBillingRow | null, now: Date): PersonalTier | null {
  const tier = normalizePersonalTier(billing?.compTier);
  if (!tier || tier === 'free' || !billing?.compUntil) return null;
  return billing.compUntil.getTime() > now.getTime() ? tier : null;
}

/**
 * The tier the user can use right now: the highest of the paid tier, an
 * active comp, and a lifetime grant.
 */
export function effectivePersonalTier(billing: PersonalBillingRow | null, now: Date): PersonalTier {
  const paid =
    billing && billing.status && LIVE_SUBSCRIPTION_STATUSES.has(billing.status)
      ? (normalizePersonalTier(billing.currentTier) ?? 'free')
      : 'free';
  const lifetime = normalizeLifetimeTier(billing?.lifetimeTier) ?? 'free';
  const comp = activeCompTier(billing, now) ?? 'free';
  return [lifetime, comp].reduce(
    (best, tier) => (isPersonalTierAtLeast(tier, best) ? tier : best),
    paid,
  );
}

export function addUtcMonths(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(date.getUTCDate(), lastDay),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

export function calendarMonthPeriod(now: Date): UsagePeriod {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

/**
 * The usage period: the Stripe billing period while subscribed (the trial
 * window while trialing), otherwise the UTC calendar month.
 */
export function resolveUsagePeriod(billing: PersonalBillingRow | null, now: Date): UsagePeriod {
  if (!billing || !hasLiveSubscription(billing) || !billing.currentPeriodEnd) {
    return calendarMonthPeriod(now);
  }

  if (billing.status === 'trialing' && billing.trialEndsAt && billing.trialEndsAt > now) {
    const start = new Date(billing.trialEndsAt.getTime() - TRIAL_DAYS_V2 * 24 * 60 * 60 * 1000);
    return { start, end: billing.trialEndsAt };
  }

  // A renewal webhook can land late; roll the period forward rather than
  // leaving the user stuck on an ended period.
  let end = billing.currentPeriodEnd;
  for (let guard = 0; end.getTime() <= now.getTime() && guard < 24; guard += 1) {
    end = addUtcMonths(end, 1);
  }
  return { start: addUtcMonths(end, -1), end };
}

/** Usage counted in `period`; a counter row from another period counts as zero. */
export function usageForPeriod(
  usage: PersonalUsageRow | null,
  period: UsagePeriod,
): Omit<PersonalUsageRow, 'periodStart' | 'periodEnd'> {
  if (!usage || usage.periodEnd.getTime() !== period.end.getTime()) {
    return { meetingsUsed: 0, aiActionsUsed: 0, obveeSecondsUsed: 0, captureMinutesUsed: 0 };
  }
  return {
    meetingsUsed: usage.meetingsUsed,
    aiActionsUsed: usage.aiActionsUsed,
    obveeSecondsUsed: usage.obveeSecondsUsed,
    captureMinutesUsed: usage.captureMinutesUsed,
  };
}

export function computeUserEntitlement(input: {
  billing: PersonalBillingRow | null;
  usage: PersonalUsageRow | null;
  creditSeconds: number;
  now: Date;
}): UserEntitlement {
  const { billing, now } = input;
  const tier = effectivePersonalTier(billing, now);
  const limits = PLAN_LIMITS[tier];
  const period = resolveUsagePeriod(billing, now);
  const usage = usageForPeriod(input.usage, period);
  const creditSeconds = Math.max(0, Math.floor(input.creditSeconds));
  const pastDue = isPersonalPastDue(billing);

  const meetingsWithinLimit =
    limits.meetingsPerMonth === null || usage.meetingsUsed < limits.meetingsPerMonth;
  const obveeIncludedLeft = Math.max(0, limits.obveeIncludedSeconds - usage.obveeSecondsUsed);
  const obveeAvailable = obveeIncludedLeft > 0 || creditSeconds > 0;
  const aiWithinLimit =
    limits.aiActionsPerMonth === null || usage.aiActionsUsed < limits.aiActionsPerMonth;

  const canTranscribeMeetings = !pastDue && tier !== 'free' && meetingsWithinLimit;
  const canUseObvee = !pastDue && isPersonalTierAtLeast(tier, 'pro') && obveeAvailable;
  const canUseAI = !pastDue && aiWithinLimit;
  const canUsePremiumIntegrations = !pastDue && isPersonalTierAtLeast(tier, 'pro');

  let reason: PersonalGateReason | undefined;
  if (pastDue) reason = 'PAST_DUE';
  else if (tier === 'free') reason = aiWithinLimit ? 'PLAN_REQUIRED_PRO' : 'FREE_QUOTA_EXCEEDED';
  else if (!meetingsWithinLimit) reason = 'MEETING_LIMIT_REACHED';
  else if (!isPersonalTierAtLeast(tier, 'pro')) reason = 'PLAN_REQUIRED_PRO';
  else if (!obveeAvailable) reason = 'OBVEE_MINUTES_EXHAUSTED';

  const trialActive = billing?.status === 'trialing';
  return {
    billingModel: 'personal_v2',
    tier,
    status: billing?.status ?? null,
    currentPeriodEnd: billing?.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: billing?.cancelAtPeriodEnd ?? false,
    compUntil: activeCompTier(billing, now) ? (billing?.compUntil?.toISOString() ?? null) : null,
    liteMigratedAt:
      tier === 'free' && billing?.liteMigratedAt ? billing.liteMigratedAt.toISOString() : null,
    trial: {
      available: !billing?.trialUsedAt && !hasLiveSubscription(billing),
      active: trialActive,
      endsAt: trialActive ? (billing?.trialEndsAt?.toISOString() ?? null) : null,
      priceCents: TRIAL_FEE_CENTS,
      days: TRIAL_DAYS_V2,
      eligibleTiers: [...TRIAL_ELIGIBLE_TIERS],
    },
    usagePeriod: { start: period.start.toISOString(), end: period.end.toISOString() },
    meetings: { included: limits.meetingsPerMonth, used: usage.meetingsUsed },
    obvee: {
      includedSeconds: limits.obveeIncludedSeconds,
      usedSeconds: usage.obveeSecondsUsed,
      creditSeconds,
    },
    aiActions: { included: limits.aiActionsPerMonth, used: usage.aiActionsUsed },
    gates: {
      canDictate: true,
      canTranscribeMeetings,
      canUseObvee,
      canUseAI,
      canUsePremiumIntegrations,
      ...(reason ? { reason } : {}),
    },
  };
}

/**
 * How a metered Obvee event is paid for: included seconds first, then credits.
 * Seconds beyond both are absorbed (the gate stops the next event).
 */
export function splitObveeSeconds(input: {
  seconds: number;
  includedSeconds: number;
  usedSecondsBefore: number;
  creditSeconds: number;
}): { fromIncluded: number; fromCredits: number; uncovered: number } {
  const seconds = Math.max(0, Math.ceil(input.seconds));
  const includedLeft = Math.max(0, input.includedSeconds - input.usedSecondsBefore);
  const fromIncluded = Math.min(seconds, includedLeft);
  const fromCredits = Math.min(seconds - fromIncluded, Math.max(0, input.creditSeconds));
  return { fromIncluded, fromCredits, uncovered: seconds - fromIncluded - fromCredits };
}

export type PersonalGate = Exclude<keyof UserEntitlement['gates'], 'reason'>;

export interface PersonalGateErrorBody {
  code: PersonalGateReason;
  message: string;
  requiredTier?: Exclude<PersonalTier, 'free'>;
  obvee?: { includedLeftSeconds: number; creditSeconds: number };
}

export interface PersonalGateDenial {
  status: 402 | 403;
  body: PersonalGateErrorBody;
}

function nextTier(tier: PersonalTier): Exclude<PersonalTier, 'free'> | undefined {
  const next = PERSONAL_TIER_ORDER[PERSONAL_TIER_ORDER.indexOf(tier) + 1];
  return next && next !== 'free' ? next : undefined;
}

const TIER_NAME: Record<PersonalTier, string> = {
  free: 'Free',
  pro: 'Pro',
  enterprise: 'Enterprise',
};

/** Why `gate` is closed, as the HTTP status and body the client gets. null when open. */
export function personalGateDenial(
  entitlement: UserEntitlement,
  gate: PersonalGate,
): PersonalGateDenial | null {
  if (entitlement.gates[gate]) return null;

  const { tier } = entitlement;
  const obvee = {
    includedLeftSeconds: Math.max(
      0,
      entitlement.obvee.includedSeconds - entitlement.obvee.usedSeconds,
    ),
    creditSeconds: entitlement.obvee.creditSeconds,
  };

  if (entitlement.gates.reason === 'PAST_DUE') {
    return {
      status: 402,
      body: {
        code: 'PAST_DUE',
        message: 'Your payment is past due. Update your payment method to keep using this feature.',
        ...(gate === 'canUseObvee' ? { obvee } : {}),
      },
    };
  }

  switch (gate) {
    case 'canTranscribeMeetings': {
      if (tier === 'free') {
        return {
          status: 403,
          body: {
            code: 'PLAN_REQUIRED_PRO',
            message: 'Meeting transcription needs the Pro plan.',
            requiredTier: 'pro',
          },
        };
      }
      const included = entitlement.meetings.included ?? 0;
      const upgrade = nextTier(tier);
      return {
        status: 402,
        body: {
          code: 'MEETING_LIMIT_REACHED',
          message:
            `You've reached your meeting limit of ${included} meetings this period on the ${TIER_NAME[tier]} plan.` +
            (upgrade ? ` Upgrade to the ${TIER_NAME[upgrade]} plan for more meetings.` : ''),
          ...(upgrade ? { requiredTier: upgrade } : {}),
        },
      };
    }
    case 'canUseObvee': {
      if (!isPersonalTierAtLeast(tier, 'pro')) {
        return {
          status: 403,
          body: {
            code: 'PLAN_REQUIRED_PRO',
            message: 'Obvee voice needs the Pro plan.',
            requiredTier: 'pro',
            obvee,
          },
        };
      }
      return {
        status: 402,
        body: {
          code: 'OBVEE_MINUTES_EXHAUSTED',
          message: `You've used all your Obvee minutes for this period. Buy more Obvee minutes (${OBVEE_CREDIT_PACK_SECONDS / 60} minutes per pack) to keep talking.`,
          obvee,
        },
      };
    }
    case 'canUseAI':
      return {
        status: 402,
        body: {
          code: 'FREE_QUOTA_EXCEEDED',
          message: `You've used all ${entitlement.aiActions.included ?? 0} free AI actions this month. Upgrade to the Pro plan for unlimited AI actions.`,
          requiredTier: 'pro',
        },
      };
    case 'canUsePremiumIntegrations':
      return {
        status: 403,
        body: {
          code: 'PLAN_REQUIRED_PRO',
          message: 'Integrations need the Pro plan.',
          requiredTier: 'pro',
        },
      };
    case 'canDictate':
    default:
      return null;
  }
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

const MAX_UNTRANSCRIBED_TURN_SECONDS = 120;
const DEFAULT_TURN_SECONDS = 5;
/** Typical speaking pace (~150 words a minute), used when no duration is sent. */
const TYPICAL_WORDS_PER_SECOND = 2.5;

/**
 * Seconds billed for one voice turn. The client's audio duration is trusted
 * only within what its transcript could plausibly take to say (1.5 to 3.5
 * words a second).
 */
export function estimateVoiceTurnSeconds(body: unknown): number {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const durationMs =
    typeof record.audioDurationMs === 'number' && Number.isFinite(record.audioDurationMs)
      ? Math.max(0, record.audioDurationMs)
      : null;
  const words = typeof record.transcript === 'string' ? countWords(record.transcript) : 0;

  let seconds: number;
  if (words > 0) {
    const min = words / 3.5;
    const max = words / 1.5;
    seconds =
      durationMs === null
        ? words / TYPICAL_WORDS_PER_SECOND
        : Math.min(max, Math.max(min, durationMs / 1000));
  } else if (durationMs !== null) {
    seconds = Math.min(MAX_UNTRANSCRIBED_TURN_SECONDS, durationMs / 1000);
  } else {
    seconds = DEFAULT_TURN_SECONDS;
  }
  return Math.max(1, Math.ceil(seconds));
}

/** Throws the 402/403 a closed personal-plan gate maps to. */
export function assertPersonalGate(entitlement: UserEntitlement, gate: PersonalGate): void {
  const denial = personalGateDenial(entitlement, gate);
  if (denial) throw new HttpException(denial.body, denial.status);
}
