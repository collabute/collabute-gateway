import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { eq, and, sql, count, sum, desc, gte, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import {
  user,
  referral,
  creditAccount,
  creditTransaction,
  flowActivation,
  organization,
} from '@/database/schema';
import type { CreditTransactionType } from '@/database/schema';
import type { CreditAccount } from '@/database/schema/referrals';
import { PersonalBillingService } from '@/commerce/billing/personal-billing.service';
import { FLOW_ACTIVATION_WORDS } from '@/commerce/growth/flow-activation';
import type {
  ReferralInfoResponse,
  ReferralHistoryItem,
  CreditBalanceResponse,
  CreditTransactionsResponse,
  GiftRole,
  ReferralGift,
  ReferralGiftResponse,
} from './referral.types';

/** The most free months a referrer can earn in any 365 days. */
export const REFERRER_REWARDS_PER_YEAR = 12;

function firstName(name: string | null): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly personalBillingService: PersonalBillingService,
  ) {}

  // ─── Referral Code ────────────────────────────────────────────────────

  async getOrCreateReferralCode(userId: string): Promise<string> {
    const [existing] = await this.drizzle.db
      .select({ referralCode: user.referralCode })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (existing?.referralCode) {
      return existing.referralCode;
    }

    const code = randomBytes(6).toString('base64url').slice(0, 8);

    await this.drizzle.db.update(user).set({ referralCode: code }).where(eq(user.id, userId));

    this.logger.log(`Generated referral code ${code} for user ${userId}`);
    return code;
  }

  // ─── Referral Info ────────────────────────────────────────────────────

  async getReferralInfo(userId: string, organizationId: string): Promise<ReferralInfoResponse> {
    const referralCode = await this.getOrCreateReferralCode(userId);

    const landingUrl = this.configService.get('LANDING_URL');
    const referralUrl = `${landingUrl}/r/${referralCode}`;

    // Count referrals by status
    const statusCounts = await this.drizzle.db
      .select({
        status: referral.status,
        count: count(),
      })
      .from(referral)
      .where(eq(referral.referrerUserId, userId))
      .groupBy(referral.status);

    const statusMap = new Map(statusCounts.map((r) => [r.status, r.count]));

    const [{ activated }] = await this.drizzle.db
      .select({ activated: count() })
      .from(referral)
      .where(and(eq(referral.referrerUserId, userId), sql`${referral.activatedAt} is not null`));

    const totalReferrals =
      (statusMap.get('PENDING') ?? 0) +
      (statusMap.get('ONBOARDED') ?? 0) +
      (statusMap.get('CONVERTED') ?? 0) +
      (statusMap.get('EXPIRED') ?? 0);

    // Sum credits earned for this organization
    const [creditsResult] = await this.drizzle.db
      .select({ total: sum(creditTransaction.amountCents) })
      .from(creditTransaction)
      .innerJoin(creditAccount, eq(creditAccount.id, creditTransaction.creditAccountId))
      .where(eq(creditAccount.organizationId, organizationId));

    const totalCreditsEarnedCents = Number(creditsResult?.total ?? 0);

    return {
      referralCode,
      referralUrl,
      stats: {
        totalReferrals,
        pendingReferrals: statusMap.get('PENDING') ?? 0,
        completedOnboarding: statusMap.get('ONBOARDED') ?? 0,
        convertedPaying: statusMap.get('CONVERTED') ?? 0,
        activatedReferrals: activated,
        totalCreditsEarnedCents,
      },
    };
  }

  // ─── Referral History ─────────────────────────────────────────────────

  async getReferralHistory(userId: string, limit = 20, offset = 0): Promise<ReferralHistoryItem[]> {
    const rows = await this.drizzle.db
      .select({
        id: referral.id,
        referredUserName: user.name,
        referredUserEmail: user.email,
        referredOrganizationName: organization.name,
        status: referral.status,
        createdAt: referral.createdAt,
        onboardedAt: referral.onboardedAt,
        convertedAt: referral.convertedAt,
      })
      .from(referral)
      .innerJoin(user, eq(user.id, referral.referredUserId))
      .leftJoin(organization, eq(organization.id, referral.referredOrganizationId))
      .where(eq(referral.referrerUserId, userId))
      .orderBy(desc(referral.createdAt))
      .limit(limit)
      .offset(offset);

    return rows;
  }

  // ─── Track Referral Signup ────────────────────────────────────────────

  async trackReferralSignup(
    referralCode: string,
    referredUserId: string,
  ): Promise<{ success: boolean }> {
    // Find referrer by code
    const [referrer] = await this.drizzle.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.referralCode, referralCode))
      .limit(1);

    if (!referrer) {
      throw new NotFoundException('Invalid referral code');
    }

    // Self-referral prevention
    if (referrer.id === referredUserId) {
      throw new BadRequestException('Cannot refer yourself');
    }

    // A person can only be referred once.
    const [existing] = await this.drizzle.db
      .select({ id: referral.id })
      .from(referral)
      .where(eq(referral.referredUserId, referredUserId))
      .limit(1);
    if (existing) {
      return { success: false };
    }

    // Insert referral row with PENDING status
    await this.drizzle.db.insert(referral).values({
      referrerUserId: referrer.id,
      referredUserId,
      status: 'PENDING',
    });

    this.logger.log(`Referral tracked: ${referrer.id} -> ${referredUserId}`);
    return { success: true };
  }

  // ─── Onboarding ──────────────────────────────────────────────────────

  /**
   * Marks the referral ONBOARDED. There is no reward at signup any more: both
   * people get a month of Pro once the referred person dictates their first
   * 2,000 Flow words (see activateReferral).
   */
  async completeOnboardingReward(referredUserId: string, referredOrgId: string): Promise<void> {
    const updated = await this.drizzle.db
      .update(referral)
      .set({
        status: 'ONBOARDED',
        onboardedAt: new Date(),
        referredOrganizationId: referredOrgId,
      })
      .where(and(eq(referral.referredUserId, referredUserId), eq(referral.status, 'PENDING')))
      .returning({ id: referral.id });

    if (updated.length > 0) {
      this.logger.log(`Referral ${updated[0].id} onboarded`);
    }
  }

  // ─── Activation: the referred person dictated 2,000 words ─────────────

  /**
   * Called once per user, when they first reach 2,000 Flow words. If someone
   * referred them, both get a month of Pro. The referrer's side is capped at
   * REFERRER_REWARDS_PER_YEAR; the referred person always gets theirs.
   * Referrals that already paid the old $10 signup credit get nothing more.
   */
  async activateReferral(referredUserId: string): Promise<void> {
    const [claimed] = await this.drizzle.db
      .update(referral)
      .set({ activatedAt: new Date() })
      .where(and(eq(referral.referredUserId, referredUserId), isNull(referral.activatedAt)))
      .returning();
    if (!claimed) return;

    this.logger.log(`Referral ${claimed.id} activated`);
    await this.rewardActivatedReferral(claimed);
  }

  /** Grants whichever side of an activated referral hasn't been rewarded yet. Safe to call again. */
  async rewardActivatedReferral(row: {
    id: string;
    referrerUserId: string;
    referredUserId: string;
  }): Promise<void> {
    if (await this.paidOldSignupCredit(row.id)) return;
    await this.rewardSide(row.id, 'referred', row.referredUserId);
    await this.rewardSide(row.id, 'referrer', row.referrerUserId);
  }

  /**
   * Safety net, hourly: retries rewards for referrals activated in the last 30
   * days whose grant failed (a Stripe or database error releases the claim).
   */
  async retryUnrewardedReferrals(): Promise<number> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await this.drizzle.db
      .select({
        id: referral.id,
        referrerUserId: referral.referrerUserId,
        referredUserId: referral.referredUserId,
      })
      .from(referral)
      .where(
        and(
          gte(referral.activatedAt, since),
          or(isNull(referral.referredRewardedAt), isNull(referral.referrerRewardedAt)),
          sql`not exists (select 1 from ${creditTransaction} where ${creditTransaction.referralId} = ${referral.id})`,
        ),
      )
      .limit(200);
    for (const row of rows) {
      await this.rewardActivatedReferral(row).catch((error: unknown) => {
        this.logger.error(`Referral ${row.id} retry failed: ${String(error)}`);
      });
    }
    return rows.length;
  }

  /** Referrals from before this change already gave both sides $10 at signup. */
  private async paidOldSignupCredit(referralId: string): Promise<boolean> {
    const [credit] = await this.drizzle.db
      .select({ id: creditTransaction.id })
      .from(creditTransaction)
      .where(eq(creditTransaction.referralId, referralId))
      .limit(1);
    return Boolean(credit);
  }

  /**
   * Claims the side's reward, then grants it. The referrer's claim checks the
   * yearly cap under a per-referrer lock, so parallel activations can't all
   * slip under it. A failed grant releases the claim for the hourly retry.
   */
  private async rewardSide(referralId: string, side: GiftRole, userId: string): Promise<void> {
    const column = side === 'referrer' ? referral.referrerRewardedAt : referral.referredRewardedAt;
    const stamp = (value: Date | null) =>
      side === 'referrer' ? { referrerRewardedAt: value } : { referredRewardedAt: value };

    const claimed = await this.drizzle.db.transaction(async (tx) => {
      if (side === 'referrer') {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`referral-reward:${userId}`}))`);
        const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
        const [{ rewarded }] = await tx
          .select({ rewarded: count() })
          .from(referral)
          .where(and(eq(referral.referrerUserId, userId), gte(referral.referrerRewardedAt, since)));
        if (rewarded >= REFERRER_REWARDS_PER_YEAR) return false;
      }
      const rows = await tx
        .update(referral)
        .set(stamp(new Date()))
        .where(and(eq(referral.id, referralId), isNull(column)))
        .returning({ id: referral.id });
      return rows.length > 0;
    });
    if (!claimed) return;

    try {
      await this.personalBillingService.grantFreeMonth(userId, {
        reason: 'Collabute referral: a free month of Pro',
        idempotencyKey: `referral-${referralId}-${side}`,
      });
    } catch (error) {
      await this.drizzle.db
        .update(referral)
        .set(stamp(null))
        .where(eq(referral.id, referralId));
      this.logger.error(`Referral ${referralId} ${side} free month failed: ${String(error)}`);
    }
  }

  // ─── Gift card in the app ────────────────────────────────────────────

  /**
   * What the desktop shows: unseen gifts (each side once), and, for someone who
   * was referred and hasn't reached 2,000 words yet, their progress.
   */
  async getGift(userId: string): Promise<ReferralGiftResponse> {
    const referrerUser = alias(user, 'referrer_user');
    const referredUser = alias(user, 'referred_user');
    const rows = await this.drizzle.db
      .select({
        id: referral.id,
        referrerUserId: referral.referrerUserId,
        referredUserId: referral.referredUserId,
        referrerName: referrerUser.name,
        referredName: referredUser.name,
        activatedAt: referral.activatedAt,
        referrerRewardedAt: referral.referrerRewardedAt,
        referredRewardedAt: referral.referredRewardedAt,
        referrerGiftSeenAt: referral.referrerGiftSeenAt,
        referredGiftSeenAt: referral.referredGiftSeenAt,
      })
      .from(referral)
      .innerJoin(referrerUser, eq(referrerUser.id, referral.referrerUserId))
      .innerJoin(referredUser, eq(referredUser.id, referral.referredUserId))
      .where(or(eq(referral.referrerUserId, userId), eq(referral.referredUserId, userId)))
      .orderBy(desc(referral.createdAt))
      .limit(50);

    const gifts: ReferralGift[] = [];
    let progress: ReferralGiftResponse['progress'] = null;
    for (const row of rows) {
      if (row.referredUserId === userId) {
        if (row.referredRewardedAt && !row.referredGiftSeenAt) {
          gifts.push({ id: row.id, role: 'referred', friendName: firstName(row.referrerName), grantedAt: row.referredRewardedAt.toISOString() });
        }
        if (!row.activatedAt) {
          const [activation] = await this.drizzle.db
            .select({ wordsTotal: flowActivation.wordsTotal })
            .from(flowActivation)
            .where(eq(flowActivation.userId, userId))
            .limit(1);
          progress = {
            wordsTotal: Math.min(activation?.wordsTotal ?? 0, FLOW_ACTIVATION_WORDS),
            goal: FLOW_ACTIVATION_WORDS,
            friendName: firstName(row.referrerName),
          };
        }
      } else if (row.referrerRewardedAt && !row.referrerGiftSeenAt) {
        gifts.push({ id: row.id, role: 'referrer', friendName: firstName(row.referredName), grantedAt: row.referrerRewardedAt.toISOString() });
      }
    }

    return { gifts, progress };
  }

  /** The user dismissed the gift card. Only their own side is marked. */
  async markGiftSeen(userId: string, referralId: string): Promise<{ success: boolean }> {
    const now = new Date();
    const asReferrer = await this.drizzle.db
      .update(referral)
      .set({ referrerGiftSeenAt: now })
      .where(and(eq(referral.id, referralId), eq(referral.referrerUserId, userId)))
      .returning({ id: referral.id });
    const asReferred = await this.drizzle.db
      .update(referral)
      .set({ referredGiftSeenAt: now })
      .where(and(eq(referral.id, referralId), eq(referral.referredUserId, userId)))
      .returning({ id: referral.id });
    return { success: asReferrer.length + asReferred.length > 0 };
  }

  // ─── Credit Account ──────────────────────────────────────────────────

  async getOrCreateCreditAccount(organizationId: string): Promise<CreditAccount> {
    const [existing] = await this.drizzle.db
      .select()
      .from(creditAccount)
      .where(eq(creditAccount.organizationId, organizationId))
      .limit(1);

    if (existing) {
      return existing;
    }

    const [created] = await this.drizzle.db
      .insert(creditAccount)
      .values({ organizationId })
      .returning();

    return created;
  }

  async getCreditBalance(organizationId: string): Promise<CreditBalanceResponse> {
    const account = await this.getOrCreateCreditAccount(organizationId);

    return {
      balanceCents: account.balanceCents,
      lifetimeEarnedCents: account.lifetimeEarnedCents,
      balanceFormatted: `$${(account.balanceCents / 100).toFixed(2)}`,
      lifetimeEarnedFormatted: `$${(account.lifetimeEarnedCents / 100).toFixed(2)}`,
    };
  }

  async getCreditTransactions(
    organizationId: string,
    limit = 20,
    offset = 0,
  ): Promise<CreditTransactionsResponse> {
    const account = await this.getOrCreateCreditAccount(organizationId);

    const [totalResult] = await this.drizzle.db
      .select({ total: count() })
      .from(creditTransaction)
      .where(eq(creditTransaction.creditAccountId, account.id));

    const transactions = await this.drizzle.db
      .select({
        id: creditTransaction.id,
        type: creditTransaction.type,
        amountCents: creditTransaction.amountCents,
        balanceAfterCents: creditTransaction.balanceAfterCents,
        description: creditTransaction.description,
        createdAt: creditTransaction.createdAt,
      })
      .from(creditTransaction)
      .where(eq(creditTransaction.creditAccountId, account.id))
      .orderBy(desc(creditTransaction.createdAt))
      .limit(limit)
      .offset(offset);

    return {
      transactions,
      total: totalResult.total,
    };
  }

  // ─── Add Credits ──────────────────────────────────────────────────────

  async addCredits(
    organizationId: string,
    amountCents: number,
    type: CreditTransactionType,
    description: string,
    referralId?: string,
  ): Promise<void> {
    await this.drizzle.db.transaction(async (tx) => {
      await this.addCreditsInTx(tx, organizationId, amountCents, type, description, referralId);
    });
  }

  // ─── Private Helpers ──────────────────────────────────────────────────

  private async addCreditsInTx(
    tx: Parameters<Parameters<typeof this.drizzle.db.transaction>[0]>[0],
    organizationId: string,
    amountCents: number,
    type: CreditTransactionType,
    description: string,
    referralId?: string,
  ): Promise<void> {
    // Get or create credit account within transaction
    let [account] = await tx
      .select()
      .from(creditAccount)
      .where(eq(creditAccount.organizationId, organizationId))
      .limit(1);

    if (!account) {
      [account] = await tx.insert(creditAccount).values({ organizationId }).returning();
    }

    const balanceAfterCents = account.balanceCents + amountCents;

    // Insert transaction record
    await tx.insert(creditTransaction).values({
      creditAccountId: account.id,
      type,
      amountCents,
      balanceAfterCents,
      description,
      referralId,
    });

    // Update account balance and lifetime earned
    await tx
      .update(creditAccount)
      .set({
        balanceCents: balanceAfterCents,
        lifetimeEarnedCents: sql`${creditAccount.lifetimeEarnedCents} + ${amountCents}`,
      })
      .where(eq(creditAccount.id, account.id));
  }
}
