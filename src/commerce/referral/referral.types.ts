import { z } from 'zod';

export const trackReferralSchema = z.object({
  referralCode: z.string().min(1).max(20),
});

export type TrackReferralDto = z.infer<typeof trackReferralSchema>;

export interface ReferralInfoResponse {
  referralCode: string;
  referralUrl: string;
  stats: {
    totalReferrals: number;
    pendingReferrals: number;
    completedOnboarding: number;
    convertedPaying: number;
    totalCreditsEarnedCents: number;
  };
}

export interface ReferralHistoryItem {
  id: string;
  referredUserName: string | null;
  referredUserEmail: string | null;
  referredOrganizationName: string | null;
  status: string;
  createdAt: Date;
  onboardedAt: Date | null;
  convertedAt: Date | null;
}

export interface CreditBalanceResponse {
  balanceCents: number;
  lifetimeEarnedCents: number;
  balanceFormatted: string;
  lifetimeEarnedFormatted: string;
}

export interface CreditTransactionItem {
  id: string;
  type: string;
  amountCents: number;
  balanceAfterCents: number;
  description: string;
  createdAt: Date;
}

export interface CreditTransactionsResponse {
  transactions: CreditTransactionItem[];
  total: number;
}
