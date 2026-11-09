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
    /** Friends who dictated their first 2,000 words, so both got a month of Pro. */
    activatedReferrals: number;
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

export type GiftRole = 'referrer' | 'referred';

/** A free month of Pro from a referral, shown once as a gift card in the app. */
export interface ReferralGift {
  /** The referral id. Send it back to mark the gift seen. */
  id: string;
  role: GiftRole;
  /** First name of the other person, if we know it. */
  friendName: string | null;
  grantedAt: string;
}

export interface ReferralGiftResponse {
  gifts: ReferralGift[];
  /** Set while a referred person is still working toward their 2,000 words. */
  progress: { wordsTotal: number; goal: number; friendName: string | null } | null;
}

export const markGiftSeenSchema = z.object({ id: z.string().min(1).max(64) });
