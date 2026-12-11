import {
  PLAN_LIMITS,
  TRIAL_ELIGIBLE_TIERS,
  createCheckoutSchema,
  createPersonalCheckoutSchema,
  createPersonalPortalSchema,
  createPortalSchema,
  getBillableSeatQuantity,
  getBillingTierForTeamSize,
  getMinimumSeatQuantity,
  normalizeLifetimeTier,
  normalizePersonalTier,
  personalTierForOrgTier,
  toPublicBillingEntitlement,
  toPublicBillingStatus,
} from './billing.types';

describe('billing public contract helpers', () => {
  it('accepts public tier names for checkout and portal input', () => {
    expect(
      createCheckoutSchema.parse({
        targetTier: 'teams',
        billingInterval: 'monthly',
      }),
    ).toEqual({
      targetTier: 'small_teams',
      billingInterval: 'monthly',
    });

    expect(
      createPortalSchema.parse({
        targetTier: 'businesses',
        billingInterval: 'annual',
      }),
    ).toEqual({
      targetTier: 'big_teams',
      billingInterval: 'annual',
    });
  });

  it('normalizes billing status responses to public tier names', () => {
    expect(
      toPublicBillingStatus({
        subscribed: true,
        status: 'active',
        currentTier: 'big_teams',
        billingInterval: 'monthly',
        seatQuantity: 5,
        legacyPricing: false,
        pendingTierChange: {
          tier: 'small_teams',
          billingInterval: 'annual',
          direction: 'downgrade',
        },
      }),
    ).toEqual({
      subscribed: true,
      status: 'active',
      currentTier: 'businesses',
      billingInterval: 'monthly',
      seatQuantity: 5,
      legacyPricing: false,
      pendingTierChange: {
        tier: 'teams',
        billingInterval: 'annual',
        direction: 'downgrade',
      },
    });
  });

  it('normalizes entitlement responses to public tier names', () => {
    expect(
      toPublicBillingEntitlement({
        subscribed: false,
        currentTier: 'free',
        requiredTier: 'small_teams',
        memberCount: 1,
        billingTeamSize: 2,
        acceptedMemberCount: 1,
        pendingInviteCount: 1,
        seats: {
          purchased: 1,
          reserved: 2,
          minimum: 1,
        },
        usagePeriod: {
          periodStart: '2026-04-01T00:00:00.000Z',
          periodEnd: '2026-05-01T00:00:00.000Z',
        },
        freeQuota: {
          meetingsLimit: 30,
          aiActionsLimit: 100,
        },
        usage: {
          meetingsUsed: 0,
          aiActionsUsed: 0,
          captureSessionsUsed: 0,
          captureMinutesUsed: 0,
        },
        gates: {
          canRecord: false,
          canUseAI: false,
          canUsePremiumIntegrations: false,
          reason: 'TEAMS_PLAN_REQUIRED',
        },
        requiresPlanUpgrade: true,
        requiresSubscription: true,
      }),
    ).toMatchObject({
      currentTier: 'starter',
      requiredTier: 'teams',
      seats: {
        purchased: 1,
        reserved: 2,
        minimum: 1,
      },
      gates: {
        reason: 'TEAMS_PLAN_REQUIRED',
      },
    });
  });
});

describe('per-seat billing rules', () => {
  it('never forces Businesses based on team size', () => {
    expect(getBillingTierForTeamSize(1)).toBe('free');
    expect(getBillingTierForTeamSize(2)).toBe('small_teams');
    expect(getBillingTierForTeamSize(100)).toBe('small_teams');
  });

  it('enforces the Businesses five-seat minimum', () => {
    expect(getMinimumSeatQuantity('small_teams')).toBe(1);
    expect(getMinimumSeatQuantity('big_teams')).toBe(5);
    expect(getBillableSeatQuantity('small_teams', 3)).toBe(3);
    expect(getBillableSeatQuantity('big_teams', 2)).toBe(5);
    expect(getBillableSeatQuantity('big_teams', 8)).toBe(8);
  });
});

describe('personal plan tier helpers (Free / Pro / Enterprise)', () => {
  it('normalizes active and legacy personal tiers', () => {
    expect(normalizePersonalTier('free')).toBe('free');
    expect(normalizePersonalTier('pro')).toBe('pro');
    expect(normalizePersonalTier('enterprise')).toBe('enterprise');
    expect(normalizePersonalTier('ultra')).toBe('pro');
    expect(normalizePersonalTier('lite')).toBe('free');
    expect(normalizePersonalTier('unknown')).toBeNull();
  });

  it('honors all AppSumo lifetime tiers as Pro', () => {
    expect(normalizeLifetimeTier('lite')).toBe('pro');
    expect(normalizeLifetimeTier('pro')).toBe('pro');
    expect(normalizeLifetimeTier('ultra')).toBe('pro');
    expect(normalizeLifetimeTier('enterprise')).toBe('enterprise');
    expect(normalizeLifetimeTier('free')).toBe('free');
    expect(normalizeLifetimeTier(null)).toBeNull();
  });

  it('only allows Pro for self-serve checkout and portal switching', () => {
    expect(TRIAL_ELIGIBLE_TIERS).toEqual(['pro']);
    expect(PLAN_LIMITS.pro.meetingsPerMonth).toBeNull();
    expect(createPersonalCheckoutSchema.parse({ targetTier: 'pro', trial: true })).toEqual({
      targetTier: 'pro',
      trial: true,
    });
    expect(createPersonalCheckoutSchema.safeParse({ targetTier: 'lite' }).success).toBe(false);
    expect(createPersonalCheckoutSchema.safeParse({ targetTier: 'ultra' }).success).toBe(false);
    expect(createPersonalCheckoutSchema.safeParse({ targetTier: 'enterprise' }).success).toBe(false);
    expect(createPersonalPortalSchema.safeParse({ targetTier: 'pro' }).success).toBe(true);
    expect(createPersonalPortalSchema.safeParse({ targetTier: 'lite' }).success).toBe(false);
  });

  it('maps both paid org tiers to Pro', () => {
    expect(personalTierForOrgTier('free')).toBe('free');
    expect(personalTierForOrgTier('small_teams')).toBe('pro');
    expect(personalTierForOrgTier('big_teams')).toBe('pro');
  });
});
