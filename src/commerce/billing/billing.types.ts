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
  capturePolicy: {
    gating: 'CORE_ENTITLEMENT';
    metering: 'METERED_UNCAPPED';
  };
  gates: {
    canRecord: boolean;
    canUseMeetingCapture: boolean;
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
