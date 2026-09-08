import Stripe from 'stripe';
import { WorkOS } from '@workos-inc/node';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { organizationBilling } from '../src/database/schema/billing';
import { isPaidStatus } from '../src/commerce/billing/billing-status';
import {
  findBillingPlanForPriceId,
  normalizeBillingInterval,
  normalizeBillingTier,
  type BillingInterval,
  type BillingPriceMatrix,
  type BillingTier,
} from '../src/commerce/billing/billing.types';

interface BillingRow {
  organizationId: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  status: string | null;
  currentTier: string | null;
  billingInterval: string | null;
  currentPeriodEnd: Date | null;
  stripePriceId: string | null;
  seatQuantity: number | null;
}

interface ReconcileTarget {
  organizationId: string;
  stripeCustomerId: string;
}

function getCurrentPeriodEnd(subscription: Stripe.Subscription): Date | null {
  const periodEnd = (subscription as { current_period_end?: number | null }).current_period_end;
  if (!periodEnd) {
    return null;
  }

  return new Date(periodEnd * 1000);
}

function pickCanonicalSubscription(subscriptions: Stripe.Subscription[]): Stripe.Subscription | null {
  if (subscriptions.length === 0) {
    return null;
  }

  const byCreatedDesc = [...subscriptions].sort(
    (a, b) => ((b as { created?: number }).created ?? 0) - ((a as { created?: number }).created ?? 0),
  );
  const nonCanceled = byCreatedDesc.find((subscription) => {
    const status = subscription.status;
    return status !== 'canceled';
  });

  return nonCanceled ?? byCreatedDesc[0] ?? null;
}

function getSubscriptionInterval(subscription: Stripe.Subscription): BillingInterval | null {
  const recurring = subscription.items.data[0]?.price?.recurring;
  if (!recurring) {
    return null;
  }

  if (recurring.interval === 'year' || recurring.interval_count === 12) {
    return 'annual';
  }

  if (recurring.interval === 'month') {
    return 'monthly';
  }

  return null;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  if (!a && !b) {
    return true;
  }

  if (!a || !b) {
    return false;
  }

  return a.getTime() === b.getTime();
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const stripeSecretKey = process.env.STRIPE_SECRET_KEY;
  const workosApiKey = process.env.WORKOS_API_KEY;
  const applyChanges = process.argv.includes('--apply');

  if (!databaseUrl || !stripeSecretKey || !workosApiKey) {
    console.error('Missing required env vars: DATABASE_URL, STRIPE_SECRET_KEY, WORKOS_API_KEY');
    process.exit(1);
  }

  const stripe = new Stripe(stripeSecretKey, { apiVersion: '2025-08-27.basil' });
  const workos = new WorkOS(workosApiKey);
  const sql = postgres(databaseUrl, { max: 1 });
  const db = drizzle(sql);
  const priceMatrix: BillingPriceMatrix = {
    small_teams: {
      monthly: process.env.STRIPE_PRO_MONTHLY_PRICE_ID,
      annual: process.env.STRIPE_PRO_ANNUAL_PRICE_ID,
    },
    big_teams: {
      monthly: process.env.STRIPE_BUSINESS_MONTHLY_PRICE_ID,
      annual: process.env.STRIPE_BUSINESS_ANNUAL_PRICE_ID,
    },
  };

  console.log(`[billing:reconcile] Mode: ${applyChanges ? 'apply' : 'dry-run'}`);

  try {
    const [workosOrgs, billingRows] = await Promise.all([
      (async () => {
        const page = await workos.organizations.listOrganizations({ limit: 100 });
        return page.autoPagination();
      })(),
      db
        .select({
          organizationId: organizationBilling.organizationId,
          stripeCustomerId: organizationBilling.stripeCustomerId,
          stripeSubscriptionId: organizationBilling.stripeSubscriptionId,
          status: organizationBilling.status,
          currentTier: organizationBilling.currentTier,
          billingInterval: organizationBilling.billingInterval,
          currentPeriodEnd: organizationBilling.currentPeriodEnd,
          stripePriceId: organizationBilling.stripePriceId,
          seatQuantity: organizationBilling.seatQuantity,
        })
        .from(organizationBilling),
    ]);

    const byOrg = new Map<string, ReconcileTarget>();
    for (const org of workosOrgs) {
      if (!org.stripeCustomerId) {
        continue;
      }
      byOrg.set(org.id, {
        organizationId: org.id,
        stripeCustomerId: org.stripeCustomerId,
      });
    }

    for (const row of billingRows) {
      if (!row.stripeCustomerId) {
        continue;
      }
      if (!byOrg.has(row.organizationId)) {
        byOrg.set(row.organizationId, {
          organizationId: row.organizationId,
          stripeCustomerId: row.stripeCustomerId,
        });
      }
    }

    const existingByOrg = new Map<string, BillingRow>();
    for (const row of billingRows) {
      existingByOrg.set(row.organizationId, row);
    }

    const targets = Array.from(byOrg.values());
    console.log(`[billing:reconcile] Targets: ${targets.length}`);

    let updated = 0;
    let unchanged = 0;
    let failures = 0;

    for (const target of targets) {
      try {
        const subscriptionList = await (
          stripe as unknown as {
            subscriptions: {
              list: (params: {
                customer: string;
                status: 'all';
                limit: number;
              }) => Promise<{ data: Stripe.Subscription[] }>;
            };
          }
        ).subscriptions.list({
          customer: target.stripeCustomerId,
          status: 'all',
          limit: 100,
        });

        const canonical = pickCanonicalSubscription(subscriptionList.data);
        const nextStatus = canonical?.status ?? 'canceled';
        const nextSubscriptionId = canonical?.id ?? null;
        const nextPeriodEnd = canonical ? getCurrentPeriodEnd(canonical) : null;
        const nextSubscriptionItem = canonical?.items.data[0];
        const nextPriceId = nextSubscriptionItem?.price?.id ?? null;
        const nextSeatQuantity = nextSubscriptionItem?.quantity ?? null;
        const current = existingByOrg.get(target.organizationId);
        const nextPlan =
          canonical && nextPriceId
            ? findBillingPlanForPriceId(priceMatrix, nextPriceId)
            : null;
        const nextTier: BillingTier =
          nextStatus === 'canceled'
            ? 'free'
            : nextPlan?.tier ??
              normalizeBillingTier(current?.currentTier) ??
              (isPaidStatus(nextStatus) ? 'small_teams' : 'free');
        const nextInterval: BillingInterval | null =
          nextPlan?.billingInterval ??
          (canonical ? getSubscriptionInterval(canonical) : null) ??
          normalizeBillingInterval(current?.billingInterval);

        const hasChange =
          current?.stripeCustomerId !== target.stripeCustomerId ||
          current?.stripeSubscriptionId !== nextSubscriptionId ||
          (current?.status ?? null) !== nextStatus ||
          (current?.currentTier ?? null) !== nextTier ||
          (current?.billingInterval ?? null) !== nextInterval ||
          (current?.stripePriceId ?? null) !== nextPriceId ||
          (current?.seatQuantity ?? null) !== nextSeatQuantity ||
          !sameInstant(current?.currentPeriodEnd ?? null, nextPeriodEnd);

        if (!hasChange) {
          unchanged += 1;
          continue;
        }

        updated += 1;
        const paidState = isPaidStatus(nextStatus) ? 'paid' : 'not-paid';
        console.log(
          `[billing:reconcile] ${applyChanges ? 'Applying' : 'Would apply'} org=${target.organizationId} status=${nextStatus} (${paidState}) subscription=${nextSubscriptionId ?? 'none'}`,
        );

        if (!applyChanges) {
          continue;
        }

        await db
          .insert(organizationBilling)
          .values({
            organizationId: target.organizationId,
            stripeCustomerId: target.stripeCustomerId,
            stripeSubscriptionId: nextSubscriptionId,
            status: nextStatus,
            currentTier: nextTier,
            billingInterval: nextInterval,
            currentPeriodEnd: nextPeriodEnd,
            stripePriceId: nextPriceId,
            seatQuantity: nextSeatQuantity,
          })
          .onConflictDoUpdate({
            target: organizationBilling.organizationId,
            set: {
              stripeCustomerId: target.stripeCustomerId,
              stripeSubscriptionId: nextSubscriptionId,
              status: nextStatus,
              currentTier: nextTier,
              billingInterval: nextInterval,
              currentPeriodEnd: nextPeriodEnd,
              stripePriceId: nextPriceId,
              seatQuantity: nextSeatQuantity,
              updatedAt: new Date(),
            },
          });
      } catch (error) {
        failures += 1;
        console.error(
          `[billing:reconcile] Failed org=${target.organizationId} customer=${target.stripeCustomerId}:`,
          error,
        );
      }
    }

    console.log(
      `[billing:reconcile] Completed updated=${updated} unchanged=${unchanged} failures=${failures}`,
    );
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error('[billing:reconcile] Fatal error:', error);
  process.exit(1);
});
