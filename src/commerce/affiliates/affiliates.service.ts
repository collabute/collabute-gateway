import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import Stripe from 'stripe';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  affiliateCommissions,
  affiliatePayouts,
  affiliateReferrals,
  affiliates,
  flowActivation,
  organization,
  organizationBilling,
  type Affiliate,
} from '@/database/schema';
import { platformAdminEmails } from '@/product/platform-admin/platform-admin.constants';
import { isPaidStatus } from '@/commerce/billing/billing-status';
import {
  AFFILIATE_CODE_PATTERN,
  COMMISSION_HOLD_DAYS,
  bountyAvailableAt,
  bountyKey,
  MIN_PAYOUT_CENTS,
  commissionAmountCents,
  commissionAvailableAt,
  commissionBaseCents,
  commissionWindowEnd,
  isWithinCommissionWindow,
  normalizeAffiliateCode,
  reversalDeltaCents,
} from './affiliate-commission';
import type {
  AffiliateAdminOverview,
  AffiliateDashboard,
  AffiliateReferralStatus,
  CreateAffiliateInput,
  PayoutDecisionInput,
  UpdateAffiliateInput,
} from './affiliates.types';

const STRIPE_API_VERSION = '2025-08-27.basil' as const;
const OPEN_PAYOUT_STATUSES = ['requested', 'processing'];

type AffiliateUser = { id: string; email: string; emailVerified?: boolean | null };

function formatUsd(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function referralStatus(
  billingStatus: string | null,
  firstPaidAt: Date | null,
): AffiliateReferralStatus {
  if (billingStatus === 'trialing') return 'trial';
  if (billingStatus === 'active' || billingStatus === 'past_due') return 'paying';
  return firstPaidAt ? 'canceled' : 'free';
}

@Injectable()
export class AffiliatesService {
  private readonly logger = new Logger(AffiliatesService.name);
  /** The billing account, where customers pay. */
  private readonly stripe: Stripe | null;
  /** The Connect platform account that pays affiliates. */
  private readonly connect: Stripe | null;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly mailer: MailerService,
  ) {
    const billingKey = this.configService.get('STRIPE_SECRET_KEY');
    const connectKey = this.configService.get('STRIPE_CONNECT_SECRET_KEY');
    this.stripe = billingKey ? new Stripe(billingKey, { apiVersion: STRIPE_API_VERSION }) : null;
    this.connect = connectKey ? new Stripe(connectKey, { apiVersion: STRIPE_API_VERSION }) : null;
  }

  // ─── Links and attribution ────────────────────────────────────────────

  async recordClick(code: string): Promise<boolean> {
    const normalized = normalizeAffiliateCode(code);
    if (!AFFILIATE_CODE_PATTERN.test(normalized)) return false;

    const rows = await this.drizzle.db
      .update(affiliates)
      .set({ clickCount: sql`${affiliates.clickCount} + 1` })
      .where(and(eq(affiliates.code, normalized), eq(affiliates.status, 'active')))
      .returning({ id: affiliates.id });
    return rows.length > 0;
  }

  /**
   * Ties a newly onboarded workspace to the affiliate whose link they came from.
   * Workspaces that already pay, and affiliates signing themselves up, earn nothing.
   */
  async attributeSignup(input: {
    code: string;
    organizationId: string;
    userId: string;
    email: string;
  }): Promise<boolean> {
    const normalized = normalizeAffiliateCode(input.code);
    if (!AFFILIATE_CODE_PATTERN.test(normalized)) return false;

    const [affiliate] = await this.drizzle.db
      .select()
      .from(affiliates)
      .where(and(eq(affiliates.code, normalized), eq(affiliates.status, 'active')))
      .limit(1);
    if (!affiliate) return false;

    const email = input.email.trim().toLowerCase();
    if (affiliate.userId === input.userId || affiliate.email === email) {
      this.logger.warn(`Affiliate ${affiliate.id} tried to refer their own workspace`);
      return false;
    }

    const [billing] = await this.drizzle.db
      .select({ status: organizationBilling.status })
      .from(organizationBilling)
      .where(eq(organizationBilling.organizationId, input.organizationId))
      .limit(1);
    if (billing && isPaidStatus(billing.status)) return false;

    const inserted = await this.drizzle.db
      .insert(affiliateReferrals)
      .values({
        affiliateId: affiliate.id,
        organizationId: input.organizationId,
        referredUserId: input.userId,
      })
      .onConflictDoNothing({ target: affiliateReferrals.organizationId })
      .returning({ id: affiliateReferrals.id });

    if (inserted.length > 0) {
      this.logger.log(`Workspace ${input.organizationId} attributed to affiliate ${affiliate.id}`);
    }
    return inserted.length > 0;
  }

  // ─── Bounty for a real user ───────────────────────────────────────────

  /**
   * Called once, when a person dictates their first 2,000 Flow words. If an
   * affiliate with a bounty brought them in, it earns the bounty (held for two
   * weeks). Like commissions, it still pays if the affiliate was paused after the
   * signup. Signups that never dictate earn nothing.
   */
  async recordActivationBounty(userId: string, activatedAt: Date): Promise<boolean> {
    const [row] = await this.drizzle.db
      .select({ referral: affiliateReferrals, affiliate: affiliates })
      .from(affiliateReferrals)
      .innerJoin(affiliates, eq(affiliates.id, affiliateReferrals.affiliateId))
      .where(eq(affiliateReferrals.referredUserId, userId))
      .limit(1);
    if (!row || row.affiliate.bountyCents <= 0) return false;

    const inserted = await this.drizzle.db
      .insert(affiliateCommissions)
      .values({
        affiliateId: row.affiliate.id,
        referralId: row.referral.id,
        organizationId: row.referral.organizationId,
        stripeInvoiceId: bountyKey(row.referral.id),
        kind: 'bounty',
        baseCents: 0,
        amountCents: row.affiliate.bountyCents,
        commissionPercent: 0,
        availableAt: bountyAvailableAt(activatedAt),
      })
      .onConflictDoNothing()
      .returning({ id: affiliateCommissions.id });

    if (inserted.length > 0) {
      this.logger.log(`Affiliate ${row.affiliate.id} earned a bounty for user ${userId}`);
    }
    return inserted.length > 0;
  }

  /** Safety net, hourly: bounties for people activated in the last 30 days whose insert failed. */
  async retryMissingBounties(): Promise<number> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await this.drizzle.db
      .select({ userId: flowActivation.userId, activatedAt: flowActivation.activatedAt })
      .from(flowActivation)
      .innerJoin(affiliateReferrals, eq(affiliateReferrals.referredUserId, flowActivation.userId))
      .innerJoin(affiliates, eq(affiliates.id, affiliateReferrals.affiliateId))
      .where(
        and(
          sql`${flowActivation.activatedAt} >= ${since}`,
          sql`${affiliates.bountyCents} > 0`,
          sql`not exists (select 1 from ${affiliateCommissions} where ${affiliateCommissions.referralId} = ${affiliateReferrals.id} and ${affiliateCommissions.kind} = 'bounty')`,
        ),
      )
      .limit(200);
    let recorded = 0;
    for (const row of rows) {
      if (row.activatedAt && (await this.recordActivationBounty(row.userId, row.activatedAt))) recorded += 1;
    }
    return recorded;
  }

  // ─── Commissions from Stripe ──────────────────────────────────────────

  async recordInvoicePaid(invoice: Stripe.Invoice, organizationId: string | null): Promise<void> {
    if (!organizationId || !invoice.id || (invoice.amount_paid ?? 0) <= 0) return;

    const [row] = await this.drizzle.db
      .select({ referral: affiliateReferrals, affiliate: affiliates })
      .from(affiliateReferrals)
      .innerJoin(affiliates, eq(affiliates.id, affiliateReferrals.affiliateId))
      .where(eq(affiliateReferrals.organizationId, organizationId))
      .limit(1);
    if (!row) return;

    const paidAtSeconds = invoice.status_transitions?.paid_at;
    const paidAt = paidAtSeconds ? new Date(paidAtSeconds * 1000) : new Date();
    const firstPaidAt = await this.ensureFirstPaidAt(row.referral.id, row.referral.firstPaidAt, paidAt);

    if (!isWithinCommissionWindow(firstPaidAt, row.affiliate.commissionMonths, paidAt)) {
      return;
    }

    const settledCents = await this.settledUsdCents(invoice);
    if (settledCents === null) {
      this.logger.error(
        `Affiliate commission skipped: no USD settlement found for invoice ${invoice.id}`,
      );
      return;
    }

    const baseCents = commissionBaseCents({
      settledCents,
      invoiceTotalCents: invoice.total,
      invoiceTotalExcludingTaxCents: invoice.total_excluding_tax,
    });
    const amountCents = commissionAmountCents(baseCents, row.affiliate.commissionPercent);
    if (amountCents <= 0) return;

    await this.drizzle.db
      .insert(affiliateCommissions)
      .values({
        affiliateId: row.affiliate.id,
        referralId: row.referral.id,
        organizationId,
        stripeInvoiceId: invoice.id,
        kind: 'commission',
        baseCents,
        amountCents,
        commissionPercent: row.affiliate.commissionPercent,
        availableAt: commissionAvailableAt(paidAt),
      })
      .onConflictDoNothing();
  }

  /** `reversedCents` is the cumulative amount refunded or lost on the charge. */
  async recordChargeReversal(charge: Stripe.Charge, reversedCents: number): Promise<void> {
    if (reversedCents <= 0) return;
    const invoiceId = await this.invoiceIdForCharge(charge);
    if (!invoiceId) return;

    const [commission] = await this.drizzle.db
      .select()
      .from(affiliateCommissions)
      .where(
        and(
          eq(affiliateCommissions.stripeInvoiceId, invoiceId),
          eq(affiliateCommissions.kind, 'commission'),
        ),
      )
      .limit(1);
    if (!commission) return;

    const [reversed] = await this.drizzle.db
      .select({ cents: sql<number>`coalesce(sum(-${affiliateCommissions.amountCents}), 0)::int` })
      .from(affiliateCommissions)
      .where(
        and(
          eq(affiliateCommissions.stripeInvoiceId, invoiceId),
          eq(affiliateCommissions.kind, 'reversal'),
        ),
      );

    const deltaCents = reversalDeltaCents({
      commissionCents: commission.amountCents,
      chargeAmountCents: charge.amount,
      refundedCents: reversedCents,
      alreadyReversedCents: reversed?.cents ?? 0,
    });
    if (deltaCents <= 0) return;

    // A reversal of money not yet withdrawable waits with it, so the balance
    // never shows a negative available amount for earnings that are still on hold.
    const now = new Date();
    const availableAt =
      !commission.payoutId && commission.availableAt > now ? commission.availableAt : now;

    await this.drizzle.db
      .insert(affiliateCommissions)
      .values({
        affiliateId: commission.affiliateId,
        referralId: commission.referralId,
        organizationId: commission.organizationId,
        stripeInvoiceId: invoiceId,
        kind: 'reversal',
        refundedThroughCents: reversedCents,
        baseCents: 0,
        amountCents: -deltaCents,
        commissionPercent: commission.commissionPercent,
        availableAt,
      })
      .onConflictDoNothing();
    this.logger.log(`Reversed ${deltaCents} cents of affiliate commission on invoice ${invoiceId}`);
  }

  async recordDisputeLost(dispute: Stripe.Dispute): Promise<void> {
    const stripe = this.stripe;
    if (!stripe) return;
    const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge.id;
    const charge = await stripe.charges.retrieve(chargeId);
    await this.recordChargeReversal(
      charge,
      Math.min(charge.amount, charge.amount_refunded + dispute.amount),
    );
  }

  private async ensureFirstPaidAt(
    referralId: string,
    current: Date | null,
    paidAt: Date,
  ): Promise<Date> {
    if (current) return current;
    const [updated] = await this.drizzle.db
      .update(affiliateReferrals)
      .set({ firstPaidAt: paidAt })
      .where(and(eq(affiliateReferrals.id, referralId), isNull(affiliateReferrals.firstPaidAt)))
      .returning({ firstPaidAt: affiliateReferrals.firstPaidAt });
    if (updated?.firstPaidAt) return updated.firstPaidAt;

    const [existing] = await this.drizzle.db
      .select({ firstPaidAt: affiliateReferrals.firstPaidAt })
      .from(affiliateReferrals)
      .where(eq(affiliateReferrals.id, referralId))
      .limit(1);
    return existing?.firstPaidAt ?? paidAt;
  }

  /**
   * What the invoice paid, in USD cents. Adaptive Pricing can bill a customer in
   * their own currency; the balance transaction holds the amount that settled in USD.
   */
  private async settledUsdCents(invoice: Stripe.Invoice): Promise<number | null> {
    if (invoice.currency === 'usd') return invoice.amount_paid;
    const stripe = this.stripe;
    if (!stripe || !invoice.id) return null;

    const payments = await stripe.invoicePayments.list({
      invoice: invoice.id,
      status: 'paid',
      limit: 10,
    });
    let total = 0;
    for (const payment of payments.data) {
      const chargeId = await this.chargeIdForPayment(stripe, payment.payment);
      if (!chargeId) return null;
      const charge = await stripe.charges.retrieve(chargeId, { expand: ['balance_transaction'] });
      const balance = charge.balance_transaction;
      if (!balance || typeof balance === 'string' || balance.currency !== 'usd') return null;
      total += balance.amount;
    }
    return total > 0 ? total : null;
  }

  private async chargeIdForPayment(
    stripe: Stripe,
    payment: Stripe.InvoicePayment.Payment,
  ): Promise<string | null> {
    if (payment.type === 'charge') {
      return typeof payment.charge === 'string' ? payment.charge : (payment.charge?.id ?? null);
    }
    const intentId =
      typeof payment.payment_intent === 'string'
        ? payment.payment_intent
        : payment.payment_intent?.id;
    if (!intentId) return null;
    const intent = await stripe.paymentIntents.retrieve(intentId);
    const latest = intent.latest_charge;
    return typeof latest === 'string' ? latest : (latest?.id ?? null);
  }

  private async invoiceIdForCharge(charge: Stripe.Charge): Promise<string | null> {
    const stripe = this.stripe;
    if (!stripe) return null;
    const intentId =
      typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
    // Subscription invoices are paid through a PaymentIntent.
    if (!intentId) return null;
    const payments = await stripe.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: intentId },
      limit: 1,
    });
    const invoice = payments.data[0]?.invoice;
    if (!invoice) return null;
    return typeof invoice === 'string' ? invoice : (invoice.id ?? null);
  }

  // ─── Affiliate dashboard ──────────────────────────────────────────────

  async getDashboard(user: AffiliateUser): Promise<AffiliateDashboard> {
    let affiliate = await this.requireAffiliate(user);
    if (affiliate.stripeAccountId && !affiliate.stripePayoutsReady) {
      affiliate = await this.refreshPayoutsReady(affiliate);
    }

    const [referrals, commissions, payouts] = await Promise.all([
      this.drizzle.db
        .select({
          id: affiliateReferrals.id,
          workspace: organization.name,
          createdAt: affiliateReferrals.createdAt,
          firstPaidAt: affiliateReferrals.firstPaidAt,
          billingStatus: organizationBilling.status,
          activatedAt: flowActivation.activatedAt,
        })
        .from(affiliateReferrals)
        .leftJoin(organization, eq(organization.id, affiliateReferrals.organizationId))
        .leftJoin(flowActivation, eq(flowActivation.userId, affiliateReferrals.referredUserId))
        .leftJoin(
          organizationBilling,
          eq(organizationBilling.organizationId, affiliateReferrals.organizationId),
        )
        .where(eq(affiliateReferrals.affiliateId, affiliate.id))
        .orderBy(desc(affiliateReferrals.createdAt)),
      this.drizzle.db
        .select({
          referralId: affiliateCommissions.referralId,
          amountCents: affiliateCommissions.amountCents,
          availableAt: affiliateCommissions.availableAt,
          payoutId: affiliateCommissions.payoutId,
        })
        .from(affiliateCommissions)
        .where(eq(affiliateCommissions.affiliateId, affiliate.id)),
      this.drizzle.db
        .select()
        .from(affiliatePayouts)
        .where(eq(affiliatePayouts.affiliateId, affiliate.id))
        .orderBy(desc(affiliatePayouts.requestedAt)),
    ]);

    const payoutStatus = new Map(payouts.map((payout) => [payout.id, payout.status]));
    const earnedByReferral = new Map<string, number>();
    const now = Date.now();
    const earnings = { pendingCents: 0, availableCents: 0, requestedCents: 0, paidCents: 0 };
    for (const commission of commissions) {
      earnedByReferral.set(
        commission.referralId,
        (earnedByReferral.get(commission.referralId) ?? 0) + commission.amountCents,
      );
      const status = commission.payoutId ? payoutStatus.get(commission.payoutId) : null;
      if (status === 'paid') earnings.paidCents += commission.amountCents;
      else if (status && OPEN_PAYOUT_STATUSES.includes(status)) {
        earnings.requestedCents += commission.amountCents;
      } else if (commission.availableAt.getTime() <= now) {
        earnings.availableCents += commission.amountCents;
      } else earnings.pendingCents += commission.amountCents;
    }

    const rows = referrals.map((referral) => {
      const status = referralStatus(referral.billingStatus, referral.firstPaidAt);
      return {
        id: referral.id,
        workspace: referral.workspace ?? 'Deleted workspace',
        status,
        signedUpAt: referral.createdAt.toISOString(),
        firstPaidAt: referral.firstPaidAt?.toISOString() ?? null,
        commissionEndsAt: referral.firstPaidAt
          ? commissionWindowEnd(referral.firstPaidAt, affiliate.commissionMonths).toISOString()
          : null,
        earnedCents: earnedByReferral.get(referral.id) ?? 0,
        activated: referral.activatedAt !== null,
      };
    });

    return {
      affiliate: {
        name: affiliate.name,
        email: affiliate.email,
        code: affiliate.code,
        link: this.affiliateLink(affiliate.code),
        commissionPercent: affiliate.commissionPercent,
        commissionMonths: affiliate.commissionMonths,
        bountyCents: affiliate.bountyCents,
        status: affiliate.status === 'paused' ? 'paused' : 'active',
      },
      stats: {
        clicks: affiliate.clickCount,
        signups: rows.length,
        trialing: rows.filter((row) => row.status === 'trial').length,
        paying: rows.filter((row) => row.status === 'paying').length,
        converted: rows.filter((row) => row.firstPaidAt !== null).length,
        activated: rows.filter((row) => row.activated).length,
      },
      earnings: {
        ...earnings,
        lifetimeCents:
          earnings.pendingCents +
          earnings.availableCents +
          earnings.requestedCents +
          earnings.paidCents,
      },
      referrals: rows,
      payouts: payouts.map((payout) => ({
        id: payout.id,
        amountCents: payout.amountCents,
        status: payout.status,
        requestedAt: payout.requestedAt.toISOString(),
        decidedAt: payout.decidedAt?.toISOString() ?? null,
      })),
      payoutSetup: {
        stripeAvailable: this.connect !== null,
        connected: affiliate.stripeAccountId !== null,
        ready: affiliate.stripePayoutsReady,
      },
      rules: { minPayoutCents: MIN_PAYOUT_CENTS, holdDays: COMMISSION_HOLD_DAYS },
    };
  }

  async startPayoutSetup(user: AffiliateUser, country?: string): Promise<{ url: string }> {
    const connect = this.requireConnect();
    const affiliate = await this.requireAffiliate(user);
    let accountId = affiliate.stripeAccountId;

    if (!accountId) {
      const platformCountry = this.configService.get('STRIPE_CONNECT_COUNTRY').toUpperCase();
      const accountCountry = (country ?? platformCountry).toUpperCase();
      try {
        const account = await connect.accounts.create(
          {
            type: 'express',
            country: accountCountry,
            email: affiliate.email,
            capabilities: { transfers: { requested: true } },
            // Partners outside the platform's country can only receive transfers.
            ...(accountCountry === platformCountry
              ? {}
              : { tos_acceptance: { service_agreement: 'recipient' as const } }),
            metadata: { affiliateId: affiliate.id },
          },
          { idempotencyKey: `affiliate-account-${affiliate.id}-${accountCountry}` },
        );
        accountId = account.id;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown Stripe error';
        this.logger.error(`Affiliate Stripe account failed for ${affiliate.id}: ${message}`);
        throw new BadRequestException(
          'Stripe could not set up payouts for that country. Email us and we will pay you another way.',
        );
      }

      const [saved] = await this.drizzle.db
        .update(affiliates)
        .set({ stripeAccountId: accountId })
        .where(and(eq(affiliates.id, affiliate.id), isNull(affiliates.stripeAccountId)))
        .returning({ stripeAccountId: affiliates.stripeAccountId });
      if (!saved) {
        const current = await this.requireAffiliate(user);
        accountId = current.stripeAccountId ?? accountId;
      }
    }

    const landingUrl = this.configService.get('LANDING_URL');
    const link = await connect.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      refresh_url: `${landingUrl}/affiliate?payouts=refresh`,
      return_url: `${landingUrl}/affiliate?payouts=done`,
    });
    return { url: link.url };
  }

  async stripeDashboardLink(user: AffiliateUser): Promise<{ url: string }> {
    const connect = this.requireConnect();
    const affiliate = await this.requireAffiliate(user);
    if (!affiliate.stripeAccountId) {
      throw new BadRequestException('Set up payouts first.');
    }
    const link = await connect.accounts.createLoginLink(affiliate.stripeAccountId);
    return { url: link.url };
  }

  async requestPayout(user: AffiliateUser): Promise<{ id: string; amountCents: number }> {
    let affiliate = await this.requireAffiliate(user);
    if (this.connect) {
      affiliate = await this.refreshPayoutsReady(affiliate);
      if (!affiliate.stripePayoutsReady) {
        throw new BadRequestException('Finish setting up payouts with Stripe first.');
      }
    }

    const payout = await this.drizzle.db.transaction(async (tx) => {
      // Locking the affiliate row serializes withdrawals, so two clicks can't
      // claim the same commissions.
      await tx
        .select({ id: affiliates.id })
        .from(affiliates)
        .where(eq(affiliates.id, affiliate.id))
        .for('update');

      const [open] = await tx
        .select({ id: affiliatePayouts.id })
        .from(affiliatePayouts)
        .where(
          and(
            eq(affiliatePayouts.affiliateId, affiliate.id),
            inArray(affiliatePayouts.status, OPEN_PAYOUT_STATUSES),
          ),
        )
        .limit(1);
      if (open) {
        throw new ConflictException('You already have a withdrawal in progress.');
      }

      const available = await tx
        .select({ id: affiliateCommissions.id, amountCents: affiliateCommissions.amountCents })
        .from(affiliateCommissions)
        .where(
          and(
            eq(affiliateCommissions.affiliateId, affiliate.id),
            isNull(affiliateCommissions.payoutId),
            lte(affiliateCommissions.availableAt, new Date()),
          ),
        );
      const amountCents = available.reduce((total, row) => total + row.amountCents, 0);
      if (amountCents < MIN_PAYOUT_CENTS) {
        throw new BadRequestException(
          `You can withdraw once you have ${formatUsd(MIN_PAYOUT_CENTS)} available.`,
        );
      }

      const [created] = await tx
        .insert(affiliatePayouts)
        .values({ affiliateId: affiliate.id, amountCents })
        .returning();
      await tx
        .update(affiliateCommissions)
        .set({ payoutId: created.id })
        .where(
          inArray(
            affiliateCommissions.id,
            available.map((row) => row.id),
          ),
        );
      return created;
    });

    await this.sendEmail({
      to: platformAdminEmails(),
      replyTo: affiliate.email,
      subject: `[Collabute] Withdrawal request - ${affiliate.name} ${formatUsd(payout.amountCents)}`,
      text: [
        `${affiliate.name} (${affiliate.email}) asked to withdraw ${formatUsd(payout.amountCents)}.`,
        '',
        affiliate.stripePayoutsReady
          ? 'Their Stripe payouts are set up. Approve it from the admin panel to send it.'
          : 'They have no Stripe payouts set up. Pay them another way, then mark it paid in the admin panel.',
        '',
        `${this.configService.get('LANDING_URL')}/admin`,
      ].join('\n'),
    });

    return { id: payout.id, amountCents: payout.amountCents };
  }

  // ─── Admin ────────────────────────────────────────────────────────────

  async adminOverview(): Promise<AffiliateAdminOverview> {
    const [rows, referralCounts, commissions, payouts] = await Promise.all([
      this.drizzle.db.select().from(affiliates).orderBy(desc(affiliates.createdAt)),
      this.drizzle.db
        .select({
          affiliateId: affiliateReferrals.affiliateId,
          signups: sql<number>`count(*)::int`,
          converted: sql<number>`count(${affiliateReferrals.firstPaidAt})::int`,
        })
        .from(affiliateReferrals)
        .groupBy(affiliateReferrals.affiliateId),
      this.drizzle.db
        .select({
          affiliateId: affiliateCommissions.affiliateId,
          amountCents: affiliateCommissions.amountCents,
          payoutStatus: affiliatePayouts.status,
        })
        .from(affiliateCommissions)
        .leftJoin(affiliatePayouts, eq(affiliatePayouts.id, affiliateCommissions.payoutId)),
      this.drizzle.db
        .select({
          payout: affiliatePayouts,
          name: affiliates.name,
          email: affiliates.email,
          payoutsReady: affiliates.stripePayoutsReady,
        })
        .from(affiliatePayouts)
        .innerJoin(affiliates, eq(affiliates.id, affiliatePayouts.affiliateId))
        .orderBy(desc(affiliatePayouts.requestedAt))
        .limit(200),
    ]);

    const counts = new Map(referralCounts.map((row) => [row.affiliateId, row]));
    const money = new Map<string, { earnedCents: number; paidCents: number }>();
    for (const commission of commissions) {
      const entry = money.get(commission.affiliateId) ?? { earnedCents: 0, paidCents: 0 };
      entry.earnedCents += commission.amountCents;
      if (commission.payoutStatus === 'paid') entry.paidCents += commission.amountCents;
      money.set(commission.affiliateId, entry);
    }

    return {
      stripeConnectConfigured: this.connect !== null,
      affiliates: rows.map((affiliate) => {
        const count = counts.get(affiliate.id);
        const totals = money.get(affiliate.id) ?? { earnedCents: 0, paidCents: 0 };
        return {
          id: affiliate.id,
          name: affiliate.name,
          email: affiliate.email,
          code: affiliate.code,
          link: this.affiliateLink(affiliate.code),
          commissionPercent: affiliate.commissionPercent,
          commissionMonths: affiliate.commissionMonths,
          bountyCents: affiliate.bountyCents,
          status: affiliate.status === 'paused' ? 'paused' : 'active',
          clicks: affiliate.clickCount,
          signups: count?.signups ?? 0,
          converted: count?.converted ?? 0,
          earnedCents: totals.earnedCents,
          paidCents: totals.paidCents,
          owedCents: totals.earnedCents - totals.paidCents,
          payoutsReady: affiliate.stripePayoutsReady,
          createdAt: affiliate.createdAt.toISOString(),
        };
      }),
      payouts: payouts.map(({ payout, name, email, payoutsReady }) => ({
        id: payout.id,
        affiliateName: name,
        affiliateEmail: email,
        amountCents: payout.amountCents,
        status: payout.status,
        method: payout.method,
        note: payout.note,
        payoutsReady,
        requestedAt: payout.requestedAt.toISOString(),
        decidedAt: payout.decidedAt?.toISOString() ?? null,
      })),
    };
  }

  async createAffiliate(input: CreateAffiliateInput): Promise<{ id: string; inviteSent: boolean }> {
    const code = normalizeAffiliateCode(input.code || input.name);
    if (!AFFILIATE_CODE_PATTERN.test(code)) {
      throw new BadRequestException('Use 3-32 letters, numbers, or dashes for the link code.');
    }

    let created: Affiliate;
    try {
      [created] = await this.drizzle.db
        .insert(affiliates)
        .values({
          name: input.name.trim(),
          email: input.email.trim().toLowerCase(),
          code,
          commissionPercent: input.commissionPercent,
          commissionMonths: input.commissionMonths,
          bountyCents: input.bountyCents,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('That email or link code is already used by an affiliate.');
      }
      throw error;
    }

    const landingUrl = this.configService.get('LANDING_URL');
    const inviteSent = await this.sendEmail({
      to: [created.email],
      subject: 'You are a Collabute affiliate',
      text: [
        `Hi ${created.name},`,
        '',
        `You're in. Share your link and earn ${created.commissionPercent}% of what every workspace you bring in pays, for their first ${created.commissionMonths} months as paying customers.`,
        ...(created.bountyCents > 0
          ? [
              '',
              `You also earn $${(created.bountyCents / 100).toFixed(2).replace(/\.00$/, '')} for every person you bring in who dictates their first 2,000 words with Flow. Signups that never dictate don't count.`,
            ]
          : []),
        '',
        `Your link: ${this.affiliateLink(created.code)}`,
        '',
        `Your dashboard: ${landingUrl}/affiliate`,
        `Sign in with ${created.email} to see your signups and earnings, set up payouts, and withdraw.`,
        '',
        'Collabute',
      ].join('\n'),
    });

    return { id: created.id, inviteSent };
  }

  async updateAffiliate(id: string, input: UpdateAffiliateInput): Promise<void> {
    const patch: Partial<typeof affiliates.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.email !== undefined) {
      patch.email = input.email.trim().toLowerCase();
      // A new address means a new person signs in; drop the old account link.
      patch.userId = null;
    }
    if (input.commissionPercent !== undefined) patch.commissionPercent = input.commissionPercent;
    if (input.commissionMonths !== undefined) patch.commissionMonths = input.commissionMonths;
    if (input.bountyCents !== undefined) patch.bountyCents = input.bountyCents;
    if (input.status !== undefined) patch.status = input.status;
    if (Object.keys(patch).length === 0) return;

    try {
      const updated = await this.drizzle.db
        .update(affiliates)
        .set(patch)
        .where(eq(affiliates.id, id))
        .returning({ id: affiliates.id });
      if (updated.length === 0) throw new NotFoundException('Affiliate not found.');
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('That email is already used by another affiliate.');
      }
      throw error;
    }
  }

  async decidePayout(payoutId: string, input: PayoutDecisionInput): Promise<{ status: string }> {
    if (input.action === 'reject') return this.rejectPayout(payoutId, input.note);
    if (input.action === 'manual') return this.markPayoutPaid(payoutId, 'manual', null, input.note);
    return this.payWithStripe(payoutId);
  }

  private async payWithStripe(payoutId: string): Promise<{ status: string }> {
    const connect = this.requireConnect();
    // Claim the request first so a double click can't send two transfers.
    const [claimed] = await this.drizzle.db
      .update(affiliatePayouts)
      .set({ status: 'processing' })
      .where(and(eq(affiliatePayouts.id, payoutId), eq(affiliatePayouts.status, 'requested')))
      .returning();
    if (!claimed) throw new ConflictException('This withdrawal is not waiting for a decision.');

    const [affiliate] = await this.drizzle.db
      .select()
      .from(affiliates)
      .where(eq(affiliates.id, claimed.affiliateId))
      .limit(1);
    const ready = affiliate ? await this.refreshPayoutsReady(affiliate) : null;
    if (!ready?.stripeAccountId || !ready.stripePayoutsReady) {
      await this.releaseClaim(payoutId);
      throw new BadRequestException(
        'Their Stripe payouts are not set up. Pay them another way and mark it paid.',
      );
    }

    let transfer: Stripe.Transfer;
    try {
      transfer = await connect.transfers.create(
        {
          amount: claimed.amountCents,
          currency: 'usd',
          destination: ready.stripeAccountId,
          description: 'Collabute affiliate commission',
          metadata: { affiliateId: ready.id, payoutId },
        },
        { idempotencyKey: `affiliate-payout-${payoutId}` },
      );
    } catch (error) {
      await this.releaseClaim(payoutId);
      const message = error instanceof Error ? error.message : 'unknown Stripe error';
      this.logger.error(`Affiliate transfer failed for payout ${payoutId}: ${message}`);
      throw new BadRequestException(`Stripe did not send it: ${message}`);
    }

    return this.markPayoutPaid(payoutId, 'stripe', transfer.id, null, ['processing']);
  }

  private async markPayoutPaid(
    payoutId: string,
    method: 'stripe' | 'manual',
    transferId: string | null,
    note: string | null | undefined,
    fromStatuses: string[] = ['requested'],
  ): Promise<{ status: string }> {
    const [paid] = await this.drizzle.db
      .update(affiliatePayouts)
      .set({
        status: 'paid',
        method,
        stripeTransferId: transferId,
        note: note?.trim() || null,
        decidedAt: new Date(),
      })
      .where(and(eq(affiliatePayouts.id, payoutId), inArray(affiliatePayouts.status, fromStatuses)))
      .returning();
    if (!paid) throw new ConflictException('This withdrawal is not waiting for a decision.');

    const [affiliate] = await this.drizzle.db
      .select({ name: affiliates.name, email: affiliates.email })
      .from(affiliates)
      .where(eq(affiliates.id, paid.affiliateId))
      .limit(1);
    if (affiliate) {
      await this.sendEmail({
        to: [affiliate.email],
        subject: `Your Collabute payout of ${formatUsd(paid.amountCents)} is on its way`,
        text: [
          `Hi ${affiliate.name},`,
          '',
          method === 'stripe'
            ? `We sent ${formatUsd(paid.amountCents)} to your Stripe account. Stripe pays it out to your bank on your payout schedule.`
            : `We paid your withdrawal of ${formatUsd(paid.amountCents)}.`,
          '',
          'Thanks for spreading the word.',
          'Collabute',
        ].join('\n'),
      });
    }
    return { status: 'paid' };
  }

  private async rejectPayout(payoutId: string, note?: string | null): Promise<{ status: string }> {
    await this.drizzle.db.transaction(async (tx) => {
      const [rejected] = await tx
        .update(affiliatePayouts)
        .set({ status: 'rejected', note: note?.trim() || null, decidedAt: new Date() })
        .where(and(eq(affiliatePayouts.id, payoutId), eq(affiliatePayouts.status, 'requested')))
        .returning({ id: affiliatePayouts.id });
      if (!rejected) throw new ConflictException('This withdrawal is not waiting for a decision.');
      // The earnings go back to their balance.
      await tx
        .update(affiliateCommissions)
        .set({ payoutId: null })
        .where(eq(affiliateCommissions.payoutId, payoutId));
    });
    return { status: 'rejected' };
  }

  private async releaseClaim(payoutId: string): Promise<void> {
    await this.drizzle.db
      .update(affiliatePayouts)
      .set({ status: 'requested' })
      .where(and(eq(affiliatePayouts.id, payoutId), eq(affiliatePayouts.status, 'processing')));
  }

  // ─── Helpers ──────────────────────────────────────────────────────────

  private affiliateLink(code: string): string {
    return `${this.configService.get('LANDING_URL')}/a/${code}`;
  }

  private requireConnect(): Stripe {
    if (!this.connect) {
      // 400 rather than 503: the gateway hides the message on 5xx responses.
      throw new BadRequestException('Stripe payouts are not set up yet.');
    }
    return this.connect;
  }

  private async requireAffiliate(user: AffiliateUser): Promise<Affiliate> {
    const email = user.email.trim().toLowerCase();
    // The email is what proves who they are, so it has to be verified.
    const matchesEmail = user.emailVerified !== false;
    const [affiliate] = await this.drizzle.db
      .select()
      .from(affiliates)
      .where(
        matchesEmail
          ? or(eq(affiliates.userId, user.id), eq(affiliates.email, email))
          : eq(affiliates.userId, user.id),
      )
      .orderBy(sql`coalesce(${affiliates.userId} = ${user.id}, false) desc`)
      .limit(1);
    if (!affiliate) {
      throw new NotFoundException('There is no affiliate account for this email.');
    }

    if (affiliate.userId !== user.id && matchesEmail && affiliate.email === email) {
      const [linked] = await this.drizzle.db
        .update(affiliates)
        .set({ userId: user.id })
        .where(eq(affiliates.id, affiliate.id))
        .returning();
      return linked ?? affiliate;
    }
    return affiliate;
  }

  private async refreshPayoutsReady(affiliate: Affiliate): Promise<Affiliate> {
    if (!this.connect || !affiliate.stripeAccountId) return affiliate;
    try {
      const account = await this.connect.accounts.retrieve(affiliate.stripeAccountId);
      const ready = account.payouts_enabled === true && account.capabilities?.transfers === 'active';
      if (ready === affiliate.stripePayoutsReady) return affiliate;
      const [updated] = await this.drizzle.db
        .update(affiliates)
        .set({ stripePayoutsReady: ready })
        .where(eq(affiliates.id, affiliate.id))
        .returning();
      return updated ?? affiliate;
    } catch (error) {
      this.logger.warn(`Could not check Stripe account ${affiliate.stripeAccountId}: ${String(error)}`);
      return affiliate;
    }
  }

  private async sendEmail(input: {
    to: string[];
    subject: string;
    text: string;
    replyTo?: string;
  }): Promise<boolean> {
    if (!this.mailer.isConfigured() || input.to.length === 0) {
      this.logger.warn(`Affiliate email not sent (mailer not configured): ${input.subject}`);
      return false;
    }
    try {
      await this.mailer.send({
        from: formatEmailFromHeader(
          this.configService.get('EMAIL_FROM_ADDRESS'),
          this.configService.get('EMAIL_FROM_NAME'),
        ),
        to: input.to,
        replyTo: input.replyTo,
        subject: input.subject,
        text: input.text,
        template: 'affiliate-notice',
      });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown email error';
      this.logger.error(`Affiliate email failed (${input.subject}): ${message}`);
      return false;
    }
  }
}
