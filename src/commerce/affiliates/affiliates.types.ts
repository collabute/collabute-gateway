import { z } from 'zod';
import { DEFAULT_BOUNTY_CENTS } from './affiliate-commission';

export const createAffiliateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  code: z.string().trim().max(40).optional(),
  commissionPercent: z.number().int().min(1).max(100).default(25),
  commissionMonths: z.number().int().min(1).max(120).default(12),
  // Flat bounty per referred person who dictates their first 2,000 Flow words.
  bountyCents: z.number().int().min(0).max(10_000).default(DEFAULT_BOUNTY_CENTS),
});

export const updateAffiliateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(254),
    commissionPercent: z.number().int().min(1).max(100),
    commissionMonths: z.number().int().min(1).max(120),
    bountyCents: z.number().int().min(0).max(10_000),
    status: z.enum(['active', 'paused']),
  })
  .partial();

export const payoutDecisionSchema = z.object({
  action: z.enum(['stripe', 'manual', 'reject']),
  note: z.string().trim().max(500).nullish(),
});

export const recordClickSchema = z.object({
  code: z.string().trim().min(1).max(64),
});

export const payoutSetupSchema = z.object({
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .optional(),
});

export type CreateAffiliateInput = z.infer<typeof createAffiliateSchema>;
export type UpdateAffiliateInput = z.infer<typeof updateAffiliateSchema>;
export type PayoutDecisionInput = z.infer<typeof payoutDecisionSchema>;

export type AffiliateReferralStatus = 'free' | 'trial' | 'paying' | 'canceled';

export interface AffiliateDashboard {
  affiliate: {
    name: string;
    email: string;
    code: string;
    link: string;
    commissionPercent: number;
    commissionMonths: number;
    /** Paid once per referred person who dictates their first 2,000 Flow words. 0 = no bounty. */
    bountyCents: number;
    status: 'active' | 'paused';
  };
  stats: {
    clicks: number;
    signups: number;
    trialing: number;
    paying: number;
    /** Workspaces that have paid at least once. */
    converted: number;
    /** Referred people who dictated their first 2,000 Flow words. */
    activated: number;
  };
  earnings: {
    /** Still inside the refund hold. */
    pendingCents: number;
    availableCents: number;
    /** On a withdrawal waiting for approval. */
    requestedCents: number;
    paidCents: number;
    lifetimeCents: number;
  };
  referrals: {
    id: string;
    workspace: string;
    status: AffiliateReferralStatus;
    signedUpAt: string;
    firstPaidAt: string | null;
    commissionEndsAt: string | null;
    earnedCents: number;
    /** Dictated their first 2,000 Flow words. */
    activated: boolean;
  }[];
  payouts: {
    id: string;
    amountCents: number;
    status: string;
    requestedAt: string;
    decidedAt: string | null;
  }[];
  payoutSetup: {
    /** False until the Connect platform key is configured. */
    stripeAvailable: boolean;
    connected: boolean;
    ready: boolean;
  };
  rules: {
    minPayoutCents: number;
    holdDays: number;
  };
}

export interface AffiliateAdminOverview {
  stripeConnectConfigured: boolean;
  affiliates: {
    id: string;
    name: string;
    email: string;
    code: string;
    link: string;
    commissionPercent: number;
    commissionMonths: number;
    bountyCents: number;
    status: 'active' | 'paused';
    clicks: number;
    signups: number;
    converted: number;
    earnedCents: number;
    paidCents: number;
    owedCents: number;
    payoutsReady: boolean;
    createdAt: string;
  }[];
  payouts: {
    id: string;
    affiliateName: string;
    affiliateEmail: string;
    amountCents: number;
    status: string;
    method: string | null;
    note: string | null;
    payoutsReady: boolean;
    requestedAt: string;
    decidedAt: string | null;
  }[];
}
