import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { eq, and, sql, count, sum, desc } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import {
  user,
  member,
  referral,
  creditAccount,
  creditTransaction,
  organization,
} from '@/database/schema';
import type { CreditTransactionType } from '@/database/schema';
import type { CreditAccount } from '@/database/schema/referrals';
import { BillingService } from '@/commerce/billing/billing.service';
import type {
  ReferralInfoResponse,
  ReferralHistoryItem,
  CreditBalanceResponse,
  CreditTransactionsResponse,
} from './referral.types';

@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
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

  // ─── Complete Onboarding Reward ───────────────────────────────────────

  async completeOnboardingReward(referredUserId: string, referredOrgId: string): Promise<void> {
    // Find PENDING referral for this referred user
    const [pendingReferral] = await this.drizzle.db
      .select()
      .from(referral)
      .where(and(eq(referral.referredUserId, referredUserId), eq(referral.status, 'PENDING')))
      .limit(1);

    if (!pendingReferral) {
      return; // No pending referral, idempotent
    }

    // Get referrer's organization via member table
    const [referrerMembership] = await this.drizzle.db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, pendingReferral.referrerUserId))
      .limit(1);

    if (!referrerMembership) {
      this.logger.warn(`Referrer ${pendingReferral.referrerUserId} has no organization`);
      return;
    }

    await this.drizzle.db.transaction(async (tx) => {
      // Update referral status to ONBOARDED
      await tx
        .update(referral)
        .set({
          status: 'ONBOARDED',
          onboardedAt: new Date(),
          referredOrganizationId: referredOrgId,
        })
        .where(eq(referral.id, pendingReferral.id));

      // Credit $10 (1000 cents) to referrer's organization
      await this.addCreditsInTx(
        tx,
        referrerMembership.organizationId,
        1000,
        'REFERRAL_SIGNUP',
        'Referral signup bonus - $10 credit',
        pendingReferral.id,
      );

      // Credit $10 (1000 cents) to referred organization
      await this.addCreditsInTx(
        tx,
        referredOrgId,
        1000,
        'INVITEE_BONUS',
        'Welcome bonus - $10 credit for joining via referral',
        pendingReferral.id,
      );
    });

    this.logger.log(`Onboarding reward completed for referral ${pendingReferral.id}`);

    // Paying referrers get the credit off their next invoice now. Everyone else
    // gets it when checkout creates their Stripe customer.
    try {
      await this.billingService.applyReferralCredits(referrerMembership.organizationId);
    } catch (error) {
      this.logger.warn(
        `Referral credits not applied for org ${referrerMembership.organizationId}: ${String(error)}`,
      );
    }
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
