/**
 * Moves organization (seat) billing to personal plans. Dry run by default:
 * reads the database and Stripe and prints every change it would make.
 *
 *   tsx scripts/billing/migrate-to-personal-plans.ts            # dry run
 *   tsx scripts/billing/migrate-to-personal-plans.ts --apply    # write
 *
 * Needs DATABASE_URL. STRIPE_SECRET_KEY is optional for a dry run (subscription
 * details then come from organization_billing) and required for --apply.
 * Safe to re-run: see planPersonalPlanMigration.
 */
import Stripe from 'stripe';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, isNotNull } from 'drizzle-orm';
import { member, organization, user } from '../../src/database/schema/auth';
import { organizationBilling, userBilling } from '../../src/database/schema/billing';
import { startupGrantApplications } from '../../src/database/schema/startup-grant-applications';
import {
  STARTUP_GRANT_MONTHS,
  addMonths,
  formatMigrationTable,
  planPersonalPlanMigration,
  type MigrationChange,
  type MigrationGrant,
  type MigrationOrg,
  type MigrationSubscription,
} from '../../src/commerce/billing/personal-plan-migration';
import { isEntrypoint } from '../is-entrypoint';

type Db = ReturnType<typeof drizzle>;

function periodEnd(subscription: Stripe.Subscription): Date | null {
  const end =
    subscription.items.data[0]?.current_period_end ??
    (subscription as { current_period_end?: number | null }).current_period_end ??
    null;
  return end ? new Date(end * 1000) : null;
}

async function loadSubscription(
  stripe: Stripe | null,
  billing: typeof organizationBilling.$inferSelect,
): Promise<MigrationSubscription | null> {
  if (!billing.stripeSubscriptionId) return null;
  if (!stripe) {
    // Dry run without Stripe: trust the billing row.
    return {
      id: billing.stripeSubscriptionId,
      status: billing.status ?? 'unknown',
      customerId: billing.stripeCustomerId ?? 'unknown',
      customerEmail: null,
      currentPeriodEnd: billing.currentPeriodEnd,
      scheduleId: null,
    };
  }
  try {
    const subscription = await stripe.subscriptions.retrieve(billing.stripeSubscriptionId, {
      expand: ['customer'],
    });
    const customer = subscription.customer;
    return {
      id: subscription.id,
      status: subscription.status,
      customerId: typeof customer === 'string' ? customer : customer.id,
      customerEmail:
        typeof customer !== 'string' && !customer.deleted ? (customer.email ?? null) : null,
      currentPeriodEnd: periodEnd(subscription),
      scheduleId:
        typeof subscription.schedule === 'string'
          ? subscription.schedule
          : (subscription.schedule?.id ?? null),
    };
  } catch (error) {
    console.warn(`Could not read subscription ${billing.stripeSubscriptionId}: ${String(error)}`);
    return null;
  }
}

async function loadGrant(
  stripe: Stripe | null,
  grant: typeof startupGrantApplications.$inferSelect,
  subscriptionId: string | null,
): Promise<MigrationGrant> {
  let promotionCodeActive: boolean | null = null;
  let endsAt = addMonths(
    grant.claimedAt ?? grant.decidedAt ?? grant.createdAt,
    STARTUP_GRANT_MONTHS,
  );

  if (stripe && grant.promotionCodeId) {
    try {
      const code = await stripe.promotionCodes.retrieve(grant.promotionCodeId);
      promotionCodeActive = code.active;
    } catch (error) {
      console.warn(`Could not read promotion code ${grant.promotionCodeId}: ${String(error)}`);
    }
  }
  // The discount Stripe actually applied knows the grant's real end.
  if (stripe && subscriptionId) {
    try {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
        expand: ['discounts'],
      });
      const discountEnd = subscription.discounts
        .filter((discount): discount is Stripe.Discount => typeof discount !== 'string')
        .map((discount) => discount.end)
        .find((end): end is number => typeof end === 'number');
      if (discountEnd) endsAt = new Date(discountEnd * 1000);
    } catch (error) {
      console.warn(`Could not read grant subscription ${subscriptionId}: ${String(error)}`);
    }
  }

  return {
    applicationId: grant.id,
    promotionCodeId: grant.promotionCodeId,
    promotionCodeActive,
    endsAt,
  };
}

export async function loadMigrationInput(db: Db, stripe: Stripe | null) {
  const [orgRows, memberRows, billingRows, grantRows, existingRows] = await Promise.all([
    db.select({ id: organization.id, name: organization.name }).from(organization),
    db
      .select({
        organizationId: member.organizationId,
        userId: member.userId,
        role: member.role,
        email: user.email,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId)),
    db.select().from(organizationBilling),
    db
      .select()
      .from(startupGrantApplications)
      .where(isNotNull(startupGrantApplications.claimedOrganizationId)),
    db.select().from(userBilling),
  ]);

  const membersByOrg = new Map<string, MigrationOrg['members']>();
  for (const row of memberRows) {
    const list = membersByOrg.get(row.organizationId) ?? [];
    list.push({ userId: row.userId, email: row.email, role: row.role });
    membersByOrg.set(row.organizationId, list);
  }
  const billingByOrg = new Map(billingRows.map((row) => [row.organizationId, row]));
  const grantByOrg = new Map(grantRows.map((row) => [row.claimedOrganizationId!, row]));

  const orgs: MigrationOrg[] = [];
  for (const org of orgRows) {
    const billing = billingByOrg.get(org.id) ?? null;
    const grantRow = grantByOrg.get(org.id) ?? null;
    const subscription = billing ? await loadSubscription(stripe, billing) : null;
    orgs.push({
      organizationId: org.id,
      name: org.name,
      members: membersByOrg.get(org.id) ?? [],
      billing: billing
        ? {
            tier: billing.currentTier,
            status: billing.status,
            stripeCustomerId: billing.stripeCustomerId,
            stripeSubscriptionId: billing.stripeSubscriptionId,
          }
        : null,
      subscription,
      grant: grantRow ? await loadGrant(stripe, grantRow, subscription?.id ?? null) : null,
    });
  }

  return { orgs, existing: existingRows };
}

async function applyChange(db: Db, stripe: Stripe, change: MigrationChange): Promise<void> {
  switch (change.kind) {
    case 'user_billing': {
      if (change.action === 'unchanged') return;
      const values = change.values;
      await db
        .insert(userBilling)
        .values({ userId: change.userId, ...values })
        .onConflictDoUpdate({
          target: userBilling.userId,
          set: { ...values, updatedAt: new Date() },
        });
      return;
    }
    case 'subscription_schedule': {
      if (change.action !== 'create' || !change.toPriceId) return;
      const metadata = {
        user_id: change.userId,
        billingModel: 'personal_v2',
        targetTier: change.toTier,
      };
      const schedule = await stripe.subscriptionSchedules.create({
        from_subscription: change.subscriptionId,
      });
      const current = schedule.phases[0];
      await stripe.subscriptionSchedules.update(schedule.id, {
        end_behavior: 'release',
        metadata: { ...metadata, personal_migration: '1' },
        phases: [
          {
            items: current.items.map((item) => ({
              price: typeof item.price === 'string' ? item.price : item.price.id,
              quantity: item.quantity ?? 1,
            })),
            start_date: current.start_date,
            end_date: current.end_date,
          },
          {
            items: [{ price: change.toPriceId, quantity: 1 }],
            iterations: 1,
            proration_behavior: 'none',
            metadata,
          },
        ],
      });
      // Webhooks route this subscription to the owner from now on.
      await stripe.subscriptions.update(change.subscriptionId, { metadata });
      return;
    }
    case 'promotion_code':
      if (change.action === 'deactivate') {
        await stripe.promotionCodes.update(change.promotionCodeId, { active: false });
      }
      return;
    case 'review':
      return;
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const databaseUrl = process.env.DATABASE_URL;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  if (apply && !stripeKey) throw new Error('STRIPE_SECRET_KEY is required with --apply');

  const sql = postgres(databaseUrl, { max: 1 });
  const db = drizzle(sql);
  const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: '2025-08-27.basil' }) : null;

  try {
    const input = await loadMigrationInput(db, stripe);
    const changes = planPersonalPlanMigration({
      ...input,
      prices: {
        pro: process.env.STRIPE_PRO_MONTHLY_PRICE_ID_V2,
        ultra: process.env.STRIPE_ULTRA_MONTHLY_PRICE_ID,
      },
      now: new Date(),
    });

    console.log(formatMigrationTable(changes));
    const pending = changes.filter(
      (change) =>
        (change.kind === 'user_billing' && change.action !== 'unchanged') ||
        (change.kind === 'subscription_schedule' && change.action === 'create') ||
        (change.kind === 'promotion_code' && change.action === 'deactivate'),
    );
    console.log(
      `\n${pending.length} change(s), ${changes.filter((c) => c.kind === 'review').length} for manual review.`,
    );

    if (!apply) {
      console.log('Dry run: nothing was written. Re-run with --apply to write.');
      return;
    }

    for (const change of pending) {
      await applyChange(db, stripe!, change);
    }
    console.log(`Applied ${pending.length} change(s).`);
  } finally {
    await sql.end();
  }
}

if (isEntrypoint(import.meta)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
