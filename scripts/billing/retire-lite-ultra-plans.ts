/**
 * Retires the Lite ($9) and Ultra ($99) personal plans and normalizes legacy
 * AppSumo lifetime tiers to Pro. Dry run by default: reads Postgres and Stripe
 * and prints every planned action without writing anything.
 *
 *   tsx scripts/billing/retire-lite-ultra-plans.ts                 # dry run
 *   tsx scripts/billing/retire-lite-ultra-plans.ts --apply         # execute
 *   tsx scripts/billing/retire-lite-ultra-plans.ts --apply --skip-emails
 *
 * Needs DATABASE_URL. STRIPE_SECRET_KEY is optional for dry runs and required
 * for --apply. Sending emails uses AWS SES (SESv2Client) with EMAIL_FROM_ADDRESS
 * (or EMAIL_FROM), EMAIL_FROM_NAME, EMAIL_REPLY_TO, SES_REGION / AWS_REGION,
 * and SES_CONFIGURATION_SET.
 *
 * Safe to re-run: see planRetireLiteUltraMigration.
 */
import { SendEmailCommand, SESv2Client, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import Stripe from 'stripe';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import { user } from '../../src/database/schema/auth';
import { userBilling } from '../../src/database/schema/billing';
import { formatEmailFromHeader } from '../../src/core/email/email-from';
import {
  buildLiteRetirementEmail,
  formatRetireMigrationTable,
  planRetireLiteUltraMigration,
  type RetireMigrationChange,
  type RetireMigrationPrices,
  type RetireStripeSubscription,
  type RetireUserBillingRow,
} from '../../src/commerce/billing/retire-lite-ultra-migration';
import { isEntrypoint } from '../is-entrypoint';

type Db = ReturnType<typeof drizzle>;

const DEFAULT_SES_REGION = 'us-east-1';

function periodEnd(subscription: Stripe.Subscription): Date | null {
  const end =
    subscription.items.data[0]?.current_period_end ??
    (subscription as { current_period_end?: number | null }).current_period_end ??
    null;
  return end ? new Date(end * 1000) : null;
}

function toRetireStripeSubscription(sub: Stripe.Subscription): RetireStripeSubscription {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const priceId = sub.items.data[0]?.price?.id ?? null;
  const scheduleId =
    typeof sub.schedule === 'string' ? sub.schedule : (sub.schedule?.id ?? null);
  return {
    id: sub.id,
    status: sub.status,
    customerId,
    userId: sub.metadata?.user_id?.trim() || null,
    priceId,
    currentPeriodEnd: periodEnd(sub),
    scheduleId,
    cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
  };
}

function isAlreadyCanceledOrMissingStripeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  if (record.code === 'resource_missing' || record.statusCode === 404) return true;
  if (typeof record.message === 'string') {
    return /no such subscription|already been canceled|canceled subscription/i.test(record.message);
  }
  return false;
}

async function listLiveStripeSubscriptionsForPrice(
  stripe: Stripe,
  priceId: string,
): Promise<RetireStripeSubscription[]> {
  const results: RetireStripeSubscription[] = [];
  for (const status of ['active', 'trialing', 'past_due', 'unpaid'] as const) {
    let startingAfter: string | undefined;
    for (;;) {
      const page = await stripe.subscriptions.list({
        price: priceId,
        status,
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      });
      for (const sub of page.data) {
        results.push(toRetireStripeSubscription(sub));
      }
      if (!page.has_more || page.data.length === 0) break;
      startingAfter = page.data[page.data.length - 1].id;
    }
  }
  return results;
}

export async function loadRetireMigrationInput(
  db: Db,
  stripe: Stripe | null,
  prices: RetireMigrationPrices,
): Promise<{
  rows: RetireUserBillingRow[];
  stripeSubscriptions: RetireStripeSubscription[];
}> {
  const dbRows = await db
    .select({
      userId: userBilling.userId,
      email: user.email,
      name: user.name,
      stripeCustomerId: userBilling.stripeCustomerId,
      stripeSubscriptionId: userBilling.stripeSubscriptionId,
      stripePriceId: userBilling.stripePriceId,
      status: userBilling.status,
      currentTier: userBilling.currentTier,
      currentPeriodEnd: userBilling.currentPeriodEnd,
      cancelAtPeriodEnd: userBilling.cancelAtPeriodEnd,
      pendingTier: userBilling.pendingTier,
      pendingEffectiveAt: userBilling.pendingEffectiveAt,
      compTier: userBilling.compTier,
      compUntil: userBilling.compUntil,
      lifetimeTier: userBilling.lifetimeTier,
      liteMigratedAt: userBilling.liteMigratedAt,
    })
    .from(userBilling)
    .innerJoin(user, eq(user.id, userBilling.userId));

  const subsById = new Map<string, RetireStripeSubscription>();

  if (stripe) {
    // 1. Scan all live Stripe subscriptions on the retired Lite and Ultra prices.
    for (const priceId of [prices.litePriceId, prices.ultraPriceId]) {
      const trimmed = priceId?.trim();
      if (!trimmed) continue;
      const subs = await listLiveStripeSubscriptionsForPrice(stripe, trimmed);
      for (const sub of subs) {
        subsById.set(sub.id, sub);
      }
    }

    // 2. Retrieve any subscription referenced on Lite/Ultra DB rows (including
    // already-canceled ones) so stale DB rows are accurately reconciled.
    for (const row of dbRows) {
      if (!row.stripeSubscriptionId || subsById.has(row.stripeSubscriptionId)) continue;
      const relevant =
        row.currentTier === 'lite' ||
        row.currentTier === 'ultra' ||
        (prices.litePriceId && row.stripePriceId === prices.litePriceId) ||
        (prices.ultraPriceId && row.stripePriceId === prices.ultraPriceId);
      if (!relevant) continue;
      try {
        const sub = await stripe.subscriptions.retrieve(row.stripeSubscriptionId);
        subsById.set(sub.id, toRetireStripeSubscription(sub));
      } catch (error) {
        console.warn(`Could not read subscription ${row.stripeSubscriptionId}: ${String(error)}`);
      }
    }
  }

  return { rows: dbRows, stripeSubscriptions: [...subsById.values()] };
}

interface SesEmailConfig {
  client: SESv2Client;
  from: string;
  replyTo?: string;
  configurationSetName?: string;
}

function buildSesConfig(): SesEmailConfig | null {
  const fromAddress =
    process.env.EMAIL_FROM_ADDRESS?.trim() || process.env.EMAIL_FROM?.trim() || '';
  if (!fromAddress) return null;
  const from = formatEmailFromHeader(fromAddress, process.env.EMAIL_FROM_NAME);
  const region =
    process.env.SES_REGION?.trim() || process.env.AWS_REGION?.trim() || DEFAULT_SES_REGION;
  const replyTo = process.env.EMAIL_REPLY_TO?.trim() || undefined;
  const configurationSetName = process.env.SES_CONFIGURATION_SET?.trim() || undefined;
  return {
    client: new SESv2Client({ region }),
    from,
    replyTo,
    configurationSetName,
  };
}

async function applyChange(
  db: Db,
  stripe: Stripe,
  ses: SesEmailConfig | null,
  change: RetireMigrationChange,
): Promise<void> {
  switch (change.kind) {
    case 'cancel_subscription': {
      try {
        await stripe.subscriptions.cancel(change.subscriptionId);
      } catch (error) {
        if (isAlreadyCanceledOrMissingStripeError(error)) {
          console.warn(
            `Subscription ${change.subscriptionId} (${change.email}) already canceled or missing in Stripe; skipping: ${String(error)}`,
          );
          return;
        }
        throw error;
      }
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
      try {
        const current = schedule.phases[0];
        if (!current || !current.end_date) {
          throw new Error(
            `Subscription schedule ${schedule.id} for ${change.subscriptionId} is missing current phase end_date`,
          );
        }
        await stripe.subscriptionSchedules.update(schedule.id, {
          end_behavior: 'release',
          metadata: { ...metadata, retire_ultra_migration: '1' },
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
      } catch (error) {
        try {
          await stripe.subscriptionSchedules.release(schedule.id);
        } catch (releaseError) {
          console.warn(
            `Failed to release broken schedule ${schedule.id} after update error: ${String(releaseError)}`,
          );
        }
        throw error;
      }
      await stripe.subscriptions.update(change.subscriptionId, { metadata });
      return;
    }
    case 'user_billing': {
      if (change.action !== 'update') return;
      await db
        .update(userBilling)
        .set({ ...change.values, updatedAt: new Date() })
        .where(eq(userBilling.userId, change.userId));
      return;
    }
    case 'send_email': {
      if (change.action !== 'send') return;
      if (!ses) {
        throw new Error('EMAIL_FROM_ADDRESS (or EMAIL_FROM) is required to send migration emails');
      }
      const content = buildLiteRetirementEmail({ name: change.name });
      const command: SendEmailCommandInput = {
        FromEmailAddress: ses.from,
        Destination: { ToAddresses: [change.email] },
        ...(ses.replyTo ? { ReplyToAddresses: [ses.replyTo] } : {}),
        Content: {
          Simple: {
            Subject: { Data: content.subject, Charset: 'UTF-8' },
            Body: {
              Html: { Data: content.html, Charset: 'UTF-8' },
              Text: { Data: content.text, Charset: 'UTF-8' },
            },
          },
        },
        EmailTags: [{ Name: 'template', Value: 'lite-plan-retired' }],
        ...(ses.configurationSetName ? { ConfigurationSetName: ses.configurationSetName } : {}),
      };
      await ses.client.send(new SendEmailCommand(command));
      return;
    }
    case 'review':
      return;
  }
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const skipEmails = process.argv.includes('--skip-emails');
  const databaseUrl = process.env.DATABASE_URL;
  const stripeKey = process.env.STRIPE_SECRET_KEY;

  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  if (apply && !stripeKey) throw new Error('STRIPE_SECRET_KEY is required with --apply');

  const prices: RetireMigrationPrices = {
    litePriceId: process.env.STRIPE_LITE_MONTHLY_PRICE_ID,
    ultraPriceId: process.env.STRIPE_ULTRA_MONTHLY_PRICE_ID,
    proPriceId: process.env.STRIPE_PRO_MONTHLY_PRICE_ID_V2,
  };

  const sql = postgres(databaseUrl, { max: 1 });
  const db = drizzle(sql);
  const stripe = stripeKey ? new Stripe(stripeKey, { apiVersion: '2025-08-27.basil' }) : null;

  try {
    const input = await loadRetireMigrationInput(db, stripe, prices);
    const changes = planRetireLiteUltraMigration({
      ...input,
      prices,
      now: new Date(),
      skipEmails,
      stripeChecked: Boolean(stripe),
    });

    console.log(formatRetireMigrationTable(changes));

    const dbUpdates = changes.filter((c) => c.kind === 'user_billing' && c.action === 'update');
    const cancels = changes.filter((c) => c.kind === 'cancel_subscription');
    const schedules = changes.filter(
      (c) => c.kind === 'subscription_schedule' && c.action === 'create',
    );
    const emails = changes.filter((c) => c.kind === 'send_email' && c.action === 'send');
    const reviews = changes.filter((c) => c.kind === 'review');

    console.log(
      `\nSummary: ${dbUpdates.length} user_billing update(s), ${cancels.length} cancel(s), ${schedules.length} schedule(s), ${emails.length} email(s), ${reviews.length} manual review(s).`,
    );

    if (!apply) {
      console.log('Dry run: nothing was written. Re-run with --apply to execute.');
      return;
    }

    const ses = emails.length > 0 ? buildSesConfig() : null;
    if (emails.length > 0 && !ses) {
      throw new Error(
        'EMAIL_FROM_ADDRESS (or EMAIL_FROM) is required to send emails. Pass --skip-emails to skip sending.',
      );
    }

    // Apply in safe order:
    // 1. Update DB rows FIRST (stamps liteMigratedAt before cancellation webhooks arrive)
    // 2. Cancel live Lite subs in Stripe
    // 3. Create Ultra -> Pro renewal schedules in Stripe
    const nonEmailChanges: RetireMigrationChange[] = [...dbUpdates, ...cancels, ...schedules];
    for (const change of nonEmailChanges) {
      await applyChange(db, stripe!, ses, change);
    }

    // 4. Send emails with per-user error handling so one SES failure never aborts the rest.
    const failedEmails: Array<{ userId: string; email: string; error: string }> = [];
    let sentEmails = 0;
    for (const emailChange of emails) {
      try {
        await applyChange(db, stripe!, ses, emailChange);
        sentEmails += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Failed to send email to ${emailChange.email} (${emailChange.userId}): ${message}`);
        failedEmails.push({ userId: emailChange.userId, email: emailChange.email, error: message });
      }
    }

    console.log(
      `Applied ${nonEmailChanges.length} DB/Stripe action(s) and sent ${sentEmails}/${emails.length} email(s).`,
    );

    if (failedEmails.length > 0) {
      console.error(`\nFailed to send ${failedEmails.length} email(s):`);
      for (const failure of failedEmails) {
        console.error(`  - ${failure.email} (${failure.userId}): ${failure.error}`);
      }
      process.exitCode = 1;
    }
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
