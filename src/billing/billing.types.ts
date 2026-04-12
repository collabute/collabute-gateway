import { z } from 'zod';

export const billingTierSchema = z.enum(['free', 'small_teams', 'big_teams']);
export const billingIntervalSchema = z.enum(['monthly', 'annual']);

export type BillingTier = z.infer<typeof billingTierSchema>;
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
  pendingTierChange?: BillingTierChange | null;
}

export interface BillingEntitlement {
  subscribed: boolean;
  currentTier: BillingTier;
  requiredTier: BillingTier;
  memberCount: number;
  billingTeamSize: number;
  acceptedMemberCount: number;
  pendingInviteCount: number;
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
  };
  gates: {
    canRecord: boolean;
    canUseAI: boolean;
    canUsePremiumIntegrations: boolean;
    reason?:
      | 'SMALL_TEAMS_PLAN_REQUIRED'
      | 'BIG_TEAMS_PLAN_REQUIRED'
      | 'FREE_QUOTA_EXCEEDED'
      | 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN'
      | 'PAST_DUE';
  };
  requiresPlanUpgrade: boolean;
  requiresSubscription?: boolean;
}

export interface BillingTeamCounts {
  acceptedMemberCount: number;
  pendingInviteCount: number;
  billingTeamSize: number;
}

export interface TeamBillingErrorPayload {
  code: 'PLAN_UPGRADE_REQUIRED';
  message: string;
  requiredTier: BillingTier;
  billingTeamSize: number;
}

export interface BillingPriceMatrix {
  small_teams: Partial<Record<BillingInterval, string>>;
  big_teams: Partial<Record<BillingInterval, string>>;
}

export const createCheckoutSchema = z.object({
  targetTier: billingTierSchema.exclude(['free']),
  billingInterval: billingIntervalSchema,
});

export type CreateCheckoutDto = z.infer<typeof createCheckoutSchema>;

export const createPortalSchema = z.object({
  returnUrl: z.string().min(1).optional(),
  targetTier: billingTierSchema.exclude(['free']).optional(),
  billingInterval: billingIntervalSchema.optional(),
});

export type CreatePortalDto = z.infer<typeof createPortalSchema>;

const BILLING_TIER_ORDER: Record<BillingTier, number> = {
  free: 0,
  small_teams: 1,
  big_teams: 2,
};

export function getBillingTierForTeamSize(teamSize: number): BillingTier {
  if (teamSize >= 5) {
    return 'big_teams';
  }

  if (teamSize >= 2) {
    return 'small_teams';
  }

  return 'free';
}

export function getFallbackPaidTierForTeamSize(teamSize: number): Exclude<BillingTier, 'free'> {
  return teamSize >= 5 ? 'big_teams' : 'small_teams';
}

export function compareBillingTiers(left: BillingTier, right: BillingTier): number {
  return BILLING_TIER_ORDER[left] - BILLING_TIER_ORDER[right];
}

export function isBillingTierSufficient(currentTier: BillingTier, requiredTier: BillingTier): boolean {
  return compareBillingTiers(currentTier, requiredTier) >= 0;
}

export function normalizeBillingTier(value: unknown): BillingTier | null {
  if (value === 'free' || value === 'small_teams' || value === 'big_teams') {
    return value;
  }

  return null;
}

export function normalizeBillingInterval(value: unknown): BillingInterval | null {
  if (value === 'monthly' || value === 'annual') {
    return value;
  }

  return null;
}

export function getRequiredTierReason(
  tier: BillingTier,
): 'SMALL_TEAMS_PLAN_REQUIRED' | 'BIG_TEAMS_PLAN_REQUIRED' | undefined {
  if (tier === 'big_teams') {
    return 'BIG_TEAMS_PLAN_REQUIRED';
  }

  if (tier === 'small_teams') {
    return 'SMALL_TEAMS_PLAN_REQUIRED';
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
