import { Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import Stripe from 'stripe';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import { member, organization, session, user } from '@/database/schema/auth';
import { obveeCreditLedger, organizationBilling, userBilling } from '@/database/schema/billing';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import {
  fillWeeklySignups,
  moneyFromStripeSubscription,
  summarizeMoney,
  summarizePersonalPlans,
  summarizeStripeMoney,
  summarizeTrialFees,
  type PersonalPlanSummary,
  type TrialFeeSummary,
  type BillingSnapshot,
  type MoneySummary,
  type MoneyWorkspace,
} from './platform-admin.summary';

const PEOPLE_LIMIT = 500;
const ACTIVITY_LIMIT = 40;
const APPLICATION_LIMIT = 200;
const STRIPE_SUBSCRIPTION_LIMIT = 1_000;
const STRIPE_MONEY_CACHE_MS = 5 * 60 * 1000;
const PLAN_PRICE_KEYS = [
  ['STRIPE_PRO_MONTHLY_PRICE_ID_V2', 'Pro'],
  ['STRIPE_LITE_MONTHLY_PRICE_ID', 'Legacy Lite'],
  ['STRIPE_ULTRA_MONTHLY_PRICE_ID', 'Legacy Ultra'],
  ['STRIPE_PRO_MONTHLY_PRICE_ID', 'Team Pro'],
  ['STRIPE_PRO_ANNUAL_PRICE_ID', 'Team Pro'],
  ['STRIPE_BUSINESS_MONTHLY_PRICE_ID', 'Business'],
  ['STRIPE_BUSINESS_ANNUAL_PRICE_ID', 'Business'],
] as const;

interface WorkOsUserPage {
  data?: unknown[];
  list_metadata?: { after?: string | null };
}

@Injectable()
export class PlatformAdminService {
  private readonly logger = new Logger(PlatformAdminService.name);
  private readonly stripe: Stripe | null;
  private stripeMoneyCache: { expiresAt: number; summary: MoneySummary } | null = null;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {
    const secretKey = this.configService.get('STRIPE_SECRET_KEY')?.trim();
    this.stripe = secretKey ? new Stripe(secretKey, { apiVersion: '2025-08-27.basil' }) : null;
  }

  async overview(now = new Date()) {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const trendStart = new Date(now.getTime() - 56 * 24 * 60 * 60 * 1000);

    const [
      totalRow,
      weekRow,
      monthRow,
      peopleRows,
      memberships,
      trendRows,
      billingRows,
      applications,
      activity,
      workosTotal,
    ] = await Promise.all([
      this.drizzle.db.select({ value: count() }).from(user),
      this.drizzle.db
        .select({ value: count() })
        .from(user)
        .where(gte(user.createdAt, sevenDaysAgo)),
      this.drizzle.db
        .select({ value: count() })
        .from(user)
        .where(gte(user.createdAt, thirtyDaysAgo)),
      this.drizzle.db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
        })
        .from(user)
        .orderBy(desc(user.createdAt))
        .limit(PEOPLE_LIMIT),
      this.drizzle.db
        .select({
          userId: member.userId,
          role: member.role,
          workspace: organization.name,
        })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId)),
      this.drizzle.db
        .select({
          week: sql<string>`to_char(date_trunc('week', ${user.createdAt}), 'YYYY-MM-DD')`,
          count: sql<number>`count(*)::int`,
        })
        .from(user)
        .where(gte(user.createdAt, trendStart))
        .groupBy(sql`date_trunc('week', ${user.createdAt})`),
      this.drizzle.db
        .select({
          organizationId: organizationBilling.organizationId,
          organizationName: organization.name,
          tier: organizationBilling.currentTier,
          interval: organizationBilling.billingInterval,
          seats: organizationBilling.seatQuantity,
          status: organizationBilling.status,
          stripeCustomerId: organizationBilling.stripeCustomerId,
          stripeSubscriptionId: organizationBilling.stripeSubscriptionId,
        })
        .from(organizationBilling)
        .innerJoin(organization, eq(organization.id, organizationBilling.organizationId)),
      this.drizzle.db
        .select({
          id: startupGrantApplications.id,
          name: startupGrantApplications.name,
          email: startupGrantApplications.email,
          company: startupGrantApplications.company,
          site: startupGrantApplications.site,
          role: startupGrantApplications.role,
          teamSize: startupGrantApplications.teamSize,
          stage: startupGrantApplications.stage,
          backer: startupGrantApplications.backer,
          useCase: startupGrantApplications.useCase,
          source: startupGrantApplications.source,
          status: startupGrantApplications.status,
          decidedAt: startupGrantApplications.decidedAt,
          createdAt: startupGrantApplications.createdAt,
        })
        .from(startupGrantApplications)
        .orderBy(desc(startupGrantApplications.createdAt))
        .limit(APPLICATION_LIMIT),
      this.drizzle.db
        .select({
          id: session.id,
          name: user.name,
          email: user.email,
          createdAt: session.createdAt,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
        })
        .from(session)
        .innerJoin(user, eq(user.id, session.userId))
        .orderBy(desc(session.createdAt))
        .limit(ACTIVITY_LIMIT),
      this.countWorkOsUsers(),
    ]);

    const membershipByUser = new Map<string, { workspace: string; role: string }>();
    for (const membership of memberships) {
      if (!membershipByUser.has(membership.userId)) {
        membershipByUser.set(membership.userId, {
          workspace: membership.workspace,
          role: membership.role,
        });
      }
    }

    const records = peopleRows.map((person) => {
      const membership = membershipByUser.get(person.id);
      return {
        id: person.id,
        name: person.name,
        email: person.email,
        createdAt: person.createdAt.toISOString(),
        workspace: membership?.workspace ?? null,
        role: membership?.role ?? null,
      };
    });

    return {
      people: {
        total: Number(totalRow[0]?.value ?? 0),
        last7Days: Number(weekRow[0]?.value ?? 0),
        last30Days: Number(monthRow[0]?.value ?? 0),
        workosTotal,
        recent: records.slice(0, 8).map(({ name, email, createdAt }) => ({
          name,
          email,
          createdAt,
        })),
        records,
      },
      money: await this.summarizeMoney(billingRows),
      ...(isBillingV2Enabled()
        ? { personalPlans: await this.summarizePersonalPlans(Number(totalRow[0]?.value ?? 0), now) }
        : {}),
      trend: fillWeeklySignups(
        trendRows.map((row) => ({ week: row.week, count: Number(row.count) })),
        now,
      ),
      applications: applications.map((application) => ({
        id: application.id,
        name: application.name,
        email: application.email,
        company: application.company,
        site: application.site,
        status: application.status === 'approved' || application.status === 'rejected'
          ? application.status
          : 'pending',
        decidedAt: application.decidedAt?.toISOString() ?? null,
        createdAt: application.createdAt.toISOString(),
      })),
      activity: activity.map((entry) => ({
        id: entry.id,
        name: entry.name,
        email: entry.email,
        createdAt: entry.createdAt.toISOString(),
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent ? entry.userAgent.slice(0, 120) : null,
      })),
    };
  }

  /**
   * Money comes from the Stripe account the gateway bills with, not from
   * organization_billing, which can keep stale rows after an account move.
   * The Stripe summary is cached for a few minutes so page loads don't each
   * page through every subscription.
   */
  private async summarizeMoney(
    billingRows: Array<
      BillingSnapshot & { stripeCustomerId: string | null; stripeSubscriptionId: string | null }
    >,
  ): Promise<MoneySummary> {
    if (!this.stripe) return summarizeMoney(billingRows);
    if (this.stripeMoneyCache && this.stripeMoneyCache.expiresAt > Date.now()) {
      return this.stripeMoneyCache.summary;
    }

    try {
      const now = new Date();
      const [subscriptions, trialFees] = await Promise.all([
        this.listLiveSubscriptions(this.stripe),
        this.summarizeTrialFees(this.stripe, now),
      ]);
      const bySubscription = new Map(
        billingRows.flatMap((row) =>
          row.stripeSubscriptionId ? [[row.stripeSubscriptionId, row] as const] : [],
        ),
      );
      const byCustomer = new Map(
        billingRows.flatMap((row) =>
          row.stripeCustomerId ? [[row.stripeCustomerId, row] as const] : [],
        ),
      );

      const organizationIds = subscriptions.map((subscription) => {
        const customerId =
          typeof subscription.customer === 'string'
            ? subscription.customer
            : subscription.customer.id;
        return (
          subscription.metadata?.organizationId ||
          bySubscription.get(subscription.id)?.organizationId ||
          byCustomer.get(customerId)?.organizationId ||
          null
        );
      });
      const names = await this.organizationNames(
        organizationIds.filter((id): id is string => id !== null),
      );

      const planNames = new Map(
        PLAN_PRICE_KEYS.flatMap(([key, plan]) => {
          const priceId = this.configService.get(key)?.trim();
          return priceId ? [[priceId, plan] as const] : [];
        }),
      );

      const workspaces = subscriptions.flatMap((subscription, index): MoneyWorkspace[] => {
        const organizationId = organizationIds[index];
        const workspace = moneyFromStripeSubscription(subscription, {
          id: organizationId ?? subscription.id,
          name:
            (organizationId ? names.get(organizationId) : undefined) ??
            customerLabel(subscription.customer),
          planNames,
          now,
        });
        return workspace ? [workspace] : [];
      });

      const summary = summarizeStripeMoney(workspaces, trialFees);
      this.stripeMoneyCache = { expiresAt: Date.now() + STRIPE_MONEY_CACHE_MS, summary };
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown Stripe error';
      this.logger.warn(`Stripe money summary failed, using billing rows: ${message}`);
      return summarizeMoney(billingRows);
    }
  }

  /** Personal plans (BILLING_V2): users by tier and flat-price MRR plus credit revenue. */
  private async summarizePersonalPlans(totalUsers: number, now: Date): Promise<PersonalPlanSummary> {
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const [rows, credits] = await Promise.all([
      this.drizzle.db
        .select({
          currentTier: userBilling.currentTier,
          status: userBilling.status,
          stripeSubscriptionId: userBilling.stripeSubscriptionId,
          currentPeriodEnd: userBilling.currentPeriodEnd,
          cancelAtPeriodEnd: userBilling.cancelAtPeriodEnd,
          trialUsedAt: userBilling.trialUsedAt,
          trialEndsAt: userBilling.trialEndsAt,
          compTier: userBilling.compTier,
          compUntil: userBilling.compUntil,
          lifetimeTier: userBilling.lifetimeTier,
        })
        .from(userBilling),
      this.drizzle.db
        .select({ seconds: sql<number>`coalesce(sum(${obveeCreditLedger.deltaSeconds}), 0)::int` })
        .from(obveeCreditLedger)
        .where(
          and(
            eq(obveeCreditLedger.reason, 'purchase'),
            gte(obveeCreditLedger.createdAt, thirtyDaysAgo),
          ),
        ),
    ]);
    return summarizePersonalPlans({
      totalUsers,
      rows,
      creditSecondsSold30d: Number(credits[0]?.seconds ?? 0),
      now,
    });
  }

  /**
   * Reads paid invoices since the trial-fee price was created, so the scan
   * stays bounded. A failure here leaves the subscription summary intact.
   */
  private async summarizeTrialFees(stripe: Stripe, now: Date): Promise<TrialFeeSummary | null> {
    const feePriceId = this.configService.get('STRIPE_TRIAL_FEE_PRICE_ID')?.trim();
    if (!feePriceId) return null;

    try {
      const price = await stripe.prices.retrieve(feePriceId);
      const invoices: Stripe.Invoice[] = [];
      for await (const invoice of stripe.invoices.list({
        status: 'paid',
        created: { gte: price.created },
        limit: 100,
      })) {
        invoices.push(invoice);
      }
      return summarizeTrialFees(invoices, feePriceId, now);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown Stripe error';
      this.logger.warn(`Stripe trial fee summary failed: ${message}`);
      return null;
    }
  }

  /**
   * How each live Stripe customer pays right now (paying, trial, or covered
   * by a coupon or credit), for email audiences. Null when Stripe is not set up.
   */
  async stripeCustomerBillingStatuses(): Promise<Map<string, 'paying' | 'trial' | 'comped'> | null> {
    if (!this.stripe) return null;
    const now = new Date();
    const statuses = new Map<string, 'paying' | 'trial' | 'comped'>();
    for (const subscription of await this.listLiveSubscriptions(this.stripe)) {
      const workspace = moneyFromStripeSubscription(subscription, {
        id: subscription.id,
        name: '',
        planNames: new Map(),
        now,
      });
      if (!workspace) continue;
      const customerId =
        typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
      if (statuses.get(customerId) !== 'paying') statuses.set(customerId, workspace.status);
    }
    return statuses;
  }

  private async listLiveSubscriptions(stripe: Stripe): Promise<Stripe.Subscription[]> {
    const pages = await Promise.all(
      (['active', 'trialing'] as const).map((status) =>
        stripe.subscriptions
          .list({
            status,
            limit: 100,
            expand: ['data.customer', 'data.discounts', 'data.latest_invoice.discounts'],
          })
          .autoPagingToArray({ limit: STRIPE_SUBSCRIPTION_LIMIT }),
      ),
    );
    return pages.flat();
  }

  private async organizationNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.drizzle.db
      .select({ id: organization.id, name: organization.name })
      .from(organization)
      .where(inArray(organization.id, [...new Set(ids)]));
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  private async countWorkOsUsers(): Promise<number | null> {
    const apiKey = this.configService.get('WORKOS_API_KEY')?.trim();
    if (!apiKey) return null;

    try {
      let total = 0;
      let after: string | undefined;

      for (let page = 0; page < 10; page += 1) {
        const url = new URL('https://api.workos.com/user_management/users');
        url.searchParams.set('limit', '100');
        if (after) url.searchParams.set('after', after);

        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!response.ok) return null;

        const body = (await response.json()) as WorkOsUserPage;
        total += body.data?.length ?? 0;
        const next = body.list_metadata?.after ?? undefined;
        if (!next) return total;
        after = next;
      }

      return total;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown WorkOS error';
      this.logger.warn(`WorkOS user count failed: ${message}`);
      return null;
    }
  }
}

function customerLabel(customer: Stripe.Subscription['customer']): string {
  if (typeof customer === 'string') return customer;
  if (customer.deleted) return customer.id;
  return customer.name || customer.email || customer.id;
}
