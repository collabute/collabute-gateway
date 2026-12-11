import { z } from 'zod';

export const billingTierSchema = z.enum(['free', 'small_teams', 'big_teams']);
export const publicBillingTierSchema = z.enum(['starter', 'teams', 'businesses']);
export const billingTierInputSchema = z
  .union([billingTierSchema, publicBillingTierSchema])
  .transform(toInternalBillingTier);
export const billingIntervalSchema = z.enum(['monthly', 'annual']);

export type BillingTier = z.infer<typeof billingTierSchema>;
export type PublicBillingTier = z.infer<typeof publicBillingTierSchema>;
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

export interface BillingTierChange {
  tier: BillingTier;
  billingInterval?: BillingInterval;
  effectiveAt?: string;
  direction?: 'upgrade' | 'downgrade';
}

export interface BillingStatus {
  subscribed: boolean;
  status?: string;
  currentTier: BillingTier;
  billingInterval?: BillingInterval;
  currentPeriodEnd?: string;
  seatQuantity?: number;
  legacyPricing?: boolean;
  pendingTierChange?: BillingTierChange | null;
}

export interface PublicBillingTierChange extends Omit<BillingTierChange, 'tier'> {
  tier: PublicBillingTier;
}

export interface PublicBillingStatus extends Omit<
  BillingStatus,
  'currentTier' | 'pendingTierChange'
> {
  currentTier: PublicBillingTier;
  pendingTierChange?: PublicBillingTierChange | null;
}

export interface BillingEntitlement {
  subscribed: boolean;
  currentTier: BillingTier;
  requiredTier: BillingTier;
  memberCount: number;
  billingTeamSize: number;
  acceptedMemberCount: number;
  pendingInviteCount: number;
  seats?: {
    purchased: number;
    reserved: number;
    minimum: number;
  };
  usagePeriod: {
    periodStart: string;
    periodEnd: string;
  };
  freeQuota: {
    meetingsLimit: number;
    aiActionsLimit: number;
  };
  usage: {
    meetingsUsed: number;
    aiActionsUsed: number;
    captureSessionsUsed: number;
    captureMinutesUsed: number;
  };
  gates: {
    canRecord: boolean;
    canUseAI: boolean;
    canUsePremiumIntegrations: boolean;
    reason?:
      | 'TEAMS_PLAN_REQUIRED'
      | 'BUSINESSES_PLAN_REQUIRED'
      | 'FREE_QUOTA_EXCEEDED'
      | 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN'
      | 'PAST_DUE';
  };
  requiresPlanUpgrade: boolean;
  requiresSubscription?: boolean;
}

export interface PublicBillingEntitlement extends Omit<
  BillingEntitlement,
  'currentTier' | 'requiredTier'
> {
  currentTier: PublicBillingTier;
  requiredTier: PublicBillingTier;
}

export interface BillingTeamCounts {
  acceptedMemberCount: number;
  pendingInviteCount: number;
  billingTeamSize: number;
}

export interface TeamBillingErrorPayload {
  code: 'PLAN_UPGRADE_REQUIRED';
  message: string;
  requiredTier: PublicBillingTier;
  billingTeamSize: number;
}

export interface BillingPriceMatrix {
  small_teams: Partial<Record<BillingInterval, string>>;
  big_teams: Partial<Record<BillingInterval, string>>;
}

export const createCheckoutSchema = z.object({
  targetTier: billingTierInputSchema.refine((tier) => tier !== 'free', {
    message: 'Paid billing tier is required',
  }),
  billingInterval: billingIntervalSchema,
});

export type CreateCheckoutDto = z.infer<typeof createCheckoutSchema>;

export const createPortalSchema = z.object({
  returnUrl: z.string().min(1).optional(),
  targetTier: billingTierInputSchema
    .refine((tier) => tier !== 'free', {
      message: 'Paid billing tier is required',
    })
    .optional(),
  billingInterval: billingIntervalSchema.optional(),
});

export type CreatePortalDto = z.infer<typeof createPortalSchema>;

export const upgradeRequestSchema = z.object({
  targetTier: billingTierInputSchema.refine((tier) => tier !== 'free', {
    message: 'Paid billing tier is required',
  }),
  feature: z.string().max(200).optional(),
});

export type UpgradeRequestDto = z.infer<typeof upgradeRequestSchema>;

const BILLING_TIER_ORDER: Record<BillingTier, number> = {
  free: 0,
  small_teams: 1,
  big_teams: 2,
};

export function getBillingTierForTeamSize(teamSize: number): BillingTier {
  return teamSize >= 2 ? 'small_teams' : 'free';
}

export function getFallbackPaidTierForTeamSize(_teamSize: number): Exclude<BillingTier, 'free'> {
  return 'small_teams';
}

export function getMinimumSeatQuantity(tier: BillingTier): number {
  return tier === 'big_teams' ? 5 : 1;
}

export function getBillableSeatQuantity(tier: BillingTier, reservedSeats: number): number {
  return Math.max(getMinimumSeatQuantity(tier), reservedSeats, 1);
}

export function compareBillingTiers(left: BillingTier, right: BillingTier): number {
  return BILLING_TIER_ORDER[left] - BILLING_TIER_ORDER[right];
}

export function isBillingTierSufficient(
  currentTier: BillingTier,
  requiredTier: BillingTier,
): boolean {
  return compareBillingTiers(currentTier, requiredTier) >= 0;
}

export function normalizeBillingTier(value: unknown): BillingTier | null {
  if (value === 'free' || value === 'small_teams' || value === 'big_teams') {
    return value;
  }

  if (value === 'starter' || value === 'teams' || value === 'businesses') {
    return toInternalBillingTier(value);
  }

  return null;
}

export function toInternalBillingTier(value: BillingTier | PublicBillingTier): BillingTier {
  switch (value) {
    case 'starter':
      return 'free';
    case 'teams':
      return 'small_teams';
    case 'businesses':
      return 'big_teams';
    default:
      return value;
  }
}

export function toPublicBillingTier(value: BillingTier): PublicBillingTier {
  switch (value) {
    case 'small_teams':
      return 'teams';
    case 'big_teams':
      return 'businesses';
    default:
      return 'starter';
  }
}

export function toPublicBillingStatus(status: BillingStatus): PublicBillingStatus {
  return {
    ...status,
    currentTier: toPublicBillingTier(status.currentTier),
    pendingTierChange: status.pendingTierChange
      ? {
          ...status.pendingTierChange,
          tier: toPublicBillingTier(status.pendingTierChange.tier),
        }
      : null,
  };
}

export function toPublicBillingEntitlement(
  entitlement: BillingEntitlement,
): PublicBillingEntitlement {
  return {
    ...entitlement,
    currentTier: toPublicBillingTier(entitlement.currentTier),
    requiredTier: toPublicBillingTier(entitlement.requiredTier),
  };
}

export function normalizeBillingInterval(value: unknown): BillingInterval | null {
  if (value === 'monthly' || value === 'annual') {
    return value;
  }

  return null;
}

export function getRequiredTierReason(
  tier: BillingTier,
): 'TEAMS_PLAN_REQUIRED' | 'BUSINESSES_PLAN_REQUIRED' | undefined {
  if (tier === 'big_teams') {
    return 'BUSINESSES_PLAN_REQUIRED';
  }

  if (tier === 'small_teams') {
    return 'TEAMS_PLAN_REQUIRED';
  }

  return undefined;
}

export function isPaymentBlockedStatus(status?: string | null): boolean {
  return (
    status === 'past_due' ||
    status === 'unpaid' ||
    status === 'incomplete' ||
    status === 'incomplete_expired'
  );
}

export function getBillingPriceId(
  priceMatrix: BillingPriceMatrix,
  tier: Exclude<BillingTier, 'free'>,
  billingInterval: BillingInterval,
): string | null {
  return priceMatrix[tier][billingInterval] ?? null;
}

export function findBillingPlanForPriceId(
  priceMatrix: BillingPriceMatrix,
  priceId: string | null | undefined,
): { tier: Exclude<BillingTier, 'free'>; billingInterval: BillingInterval } | null {
  if (!priceId) {
    return null;
  }

  for (const tier of ['small_teams', 'big_teams'] as const) {
    for (const billingInterval of ['monthly', 'annual'] as const) {
      if (priceMatrix[tier][billingInterval] === priceId) {
        return { tier, billingInterval };
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Personal plans (BILLING_V2=1): one flat monthly plan per user.
// ---------------------------------------------------------------------------

export const personalTierSchema = z.enum(['free', 'pro', 'enterprise']);
export type PersonalTier = z.infer<typeof personalTierSchema>;
export type PaidPersonalTier = Exclude<PersonalTier, 'free'>;
export type CheckoutPersonalTier = 'pro';

export interface PlanLimits {
  priceCents: number;
  /** Meetings that can be transcribed per usage period. null = unlimited. */
  meetingsPerMonth: number | null;
  /** Obvee voice seconds included per usage period. */
  obveeIncludedSeconds: number;
  /** Non-voice AI actions per usage period. null = unlimited. */
  aiActionsPerMonth: number | null;
  canBuyObveeCredits: boolean;
  trialEligible: boolean;
}

/** The single source of truth for what each personal plan includes. */
export const PLAN_LIMITS: Readonly<Record<PersonalTier, Readonly<PlanLimits>>> = {
  free: {
    priceCents: 0,
    meetingsPerMonth: 0,
    obveeIncludedSeconds: 0,
    aiActionsPerMonth: 100,
    canBuyObveeCredits: false,
    trialEligible: false,
  },
  pro: {
    priceCents: 2_900,
    meetingsPerMonth: null,
    obveeIncludedSeconds: 6_000,
    aiActionsPerMonth: null,
    canBuyObveeCredits: true,
    trialEligible: true,
  },
  enterprise: {
    priceCents: 0,
    meetingsPerMonth: null,
    obveeIncludedSeconds: 12_000,
    aiActionsPerMonth: null,
    canBuyObveeCredits: true,
    trialEligible: false,
  },
};

export const PERSONAL_TIER_ORDER: readonly PersonalTier[] = ['free', 'pro', 'enterprise'];
export const TRIAL_DAYS_V2 = 7;
export const TRIAL_FEE_CENTS = 200;
export const TRIAL_ELIGIBLE_TIERS = PERSONAL_TIER_ORDER.filter(
  (tier) => PLAN_LIMITS[tier].trialEligible,
) as Array<'pro'>;
/** One Obvee credit pack: 10 minutes for $5. Credits never expire. */
export const OBVEE_CREDIT_PACK_SECONDS = 600;
export const OBVEE_CREDIT_PACK_CENTS = 500;
export const MAX_OBVEE_CREDIT_PACKS = 20;

export type ObveeUsageSource = 'voice_turn' | 'tts' | 'agent_job';
export type ObveeCreditReason = 'purchase' | 'usage' | 'adjustment';

export type PersonalGateReason =
  | 'PLAN_REQUIRED_PRO'
  | 'MEETING_LIMIT_REACHED'
  | 'OBVEE_MINUTES_EXHAUSTED'
  | 'FREE_QUOTA_EXCEEDED'
  | 'PAST_DUE';

export interface UserEntitlement {
  billingModel: 'personal_v2';
  tier: PersonalTier;
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  compUntil: string | null;
  liteMigratedAt: string | null;
  trial: {
    available: boolean;
    active: boolean;
    endsAt: string | null;
    priceCents: number;
    days: number;
    eligibleTiers: Array<'pro'>;
  };
  usagePeriod: { start: string; end: string };
  meetings: { included: number | null; used: number };
  obvee: { includedSeconds: number; usedSeconds: number; creditSeconds: number };
  aiActions: { included: number | null; used: number };
  gates: {
    canDictate: boolean;
    canTranscribeMeetings: boolean;
    canUseObvee: boolean;
    canUseAI: boolean;
    canUsePremiumIntegrations: boolean;
    reason?: PersonalGateReason;
  };
}

export const createPersonalCheckoutSchema = z.object({
  targetTier: z.enum(['pro']),
  trial: z.boolean().optional(),
  returnUrl: z.string().min(1).max(2_000).optional(),
});
export type CreatePersonalCheckoutDto = z.infer<typeof createPersonalCheckoutSchema>;

export const createObveeCreditsCheckoutSchema = z.object({
  packs: z.number().int().min(1).max(MAX_OBVEE_CREDIT_PACKS),
  returnUrl: z.string().min(1).max(2_000).optional(),
});
export type CreateObveeCreditsCheckoutDto = z.infer<typeof createObveeCreditsCheckoutSchema>;

export const createPersonalPortalSchema = z.object({
  returnUrl: z.string().min(1).max(2_000).optional(),
  targetTier: z.enum(['pro']).optional(),
});
export type CreatePersonalPortalDto = z.infer<typeof createPersonalPortalSchema>;

export type PersonalPriceMap = Partial<Record<PaidPersonalTier, string>>;

export function normalizePersonalTier(value: unknown): PersonalTier | null {
  if (value === 'free' || value === 'pro' || value === 'enterprise') return value;
  if (value === 'ultra') return 'pro';
  if (value === 'lite') return 'free';
  return null;
}

/**
 * Lifetime grants (AppSumo tiers 1/2/3) are always honored as Pro, even if
 * stored as legacy 'lite' or 'ultra'.
 */
export function normalizeLifetimeTier(value: unknown): PersonalTier | null {
  if (value === 'lite' || value === 'pro' || value === 'ultra') return 'pro';
  if (value === 'enterprise') return 'enterprise';
  if (value === 'free') return 'free';
  return null;
}

export function comparePersonalTiers(left: PersonalTier, right: PersonalTier): number {
  return PERSONAL_TIER_ORDER.indexOf(left) - PERSONAL_TIER_ORDER.indexOf(right);
}

export function isPersonalTierAtLeast(tier: PersonalTier, required: PersonalTier): boolean {
  return comparePersonalTiers(tier, required) >= 0;
}

export function findPersonalTierForPriceId(
  prices: PersonalPriceMap,
  priceId: string | null | undefined,
): PaidPersonalTier | null {
  if (!priceId) return null;
  for (const tier of ['pro', 'enterprise'] as const) {
    if (prices[tier] === priceId) return tier;
  }
  return null;
}

/** The flat personal plan an org-billed tier becomes in the personal-plans migration. */
export function personalTierForOrgTier(tier: BillingTier): PersonalTier {
  if (tier === 'small_teams' || tier === 'big_teams') return 'pro';
  return 'free';
}

const truthyFlag = new Set(['1', 'true', 'yes', 'on']);

/** BILLING_V2=1 switches billing, gating and sessions to personal plans. */
export function isBillingV2Enabled(): boolean {
  const value = process.env.BILLING_V2;
  return Boolean(value && truthyFlag.has(value.trim().toLowerCase()));
}
