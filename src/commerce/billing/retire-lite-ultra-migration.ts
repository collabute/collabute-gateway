import { normalizePersonalTier, type PersonalTier } from './billing.types';

/**
 * Plans the retirement of the Lite ($9) and Ultra ($99) personal plans.
 * Pure logic: scripts/billing/retire-lite-ultra-plans.ts gathers rows from
 * Postgres and Stripe, prints this plan, and applies it only with --apply.
 *
 * - Lite customers (currentTier='lite', live Stripe Lite subscription, or
 *   compTier='lite'):
 *   1. Cancel any live Stripe Lite subscription immediately.
 *   2. Reset Lite user_billing rows to Free (never clobbering a concurrent
 *      live Pro/Ultra/Enterprise DB subscription), clear Lite comp, and stamp
 *      liteMigratedAt = existing.liteMigratedAt ?? now only when the user
 *      actually had a live Lite subscription or active Lite comp and lands on
 *      Free without a lifetime grant.
 *   3. Schedule a one-time transactional resubscribe email for users landing
 *      on Free from a live Lite sub/comp (skipped if liteMigratedAt is already
 *      set or --skip-emails was passed).
 * - Ultra customers (currentTier='ultra', live Stripe Ultra subscription, or
 *   compTier='ultra'):
 *   1. Schedule live Stripe Ultra subscription to switch to Pro ($29/mo) at
 *      current_period_end (quantity 1, proration_behavior='none') unless it
 *      already has a schedule or is already set to cancel at period end. Flag
 *      for manual review if current_period_end is missing.
 *   2. Update user_billing currentTier='pro', pendingTier='pro',
 *      pendingEffectiveAt=currentPeriodEnd (unless canceling at period end),
 *      and compTier='pro' if Ultra comp.
 * - AppSumo lifetime users (lifetimeTier='lite' or 'ultra'):
 *   Update user_billing.lifetimeTier = 'pro' without canceling, downgrading,
 *   setting liteMigratedAt, or sending Lite cancellation emails.
 *
 * Safe to re-run: field diffs skip unchanged rows, subscriptions with an
 * existing schedule are skipped, and emails only fire when liteMigratedAt was
 * not already set.
 */

export const LIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid']);
const ENDED_SUBSCRIPTION_STATUSES = new Set(['canceled', 'incomplete_expired']);

export interface RetireUserBillingRow {
  userId: string;
  email: string;
  name: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  status: string | null;
  currentTier: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  pendingTier: string | null;
  pendingEffectiveAt: Date | null;
  compTier: string | null;
  compUntil: Date | null;
  lifetimeTier: string | null;
  liteMigratedAt: Date | null;
}

export interface RetireStripeSubscription {
  id: string;
  status: string;
  customerId: string;
  userId: string | null;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  scheduleId: string | null;
  cancelAtPeriodEnd?: boolean;
}

export interface RetireMigrationPrices {
  litePriceId?: string | null;
  ultraPriceId?: string | null;
  proPriceId?: string | null;
}

export interface RetireUserBillingValues {
  currentTier: PersonalTier;
  status: string | null;
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  pendingTier: PersonalTier | null;
  pendingEffectiveAt: Date | null;
  compTier: PersonalTier | null;
  compUntil: Date | null;
  lifetimeTier: PersonalTier | null;
  liteMigratedAt: Date | null;
}

export type RetireMigrationChange =
  | {
      kind: 'cancel_subscription';
      action: 'cancel';
      userId: string;
      email: string;
      subscriptionId: string;
      status: string;
      note: string;
    }
  | {
      kind: 'subscription_schedule';
      action: 'create' | 'skip';
      userId: string;
      email: string;
      subscriptionId: string;
      fromTier: 'ultra';
      toTier: 'pro';
      toPriceId: string | null;
      effectiveAt: Date | null;
      note: string;
    }
  | {
      kind: 'user_billing';
      action: 'update' | 'unchanged';
      userId: string;
      email: string;
      values: RetireUserBillingValues;
      changedFields: Array<keyof RetireUserBillingValues>;
      note: string;
    }
  | {
      kind: 'send_email';
      action: 'send' | 'skip';
      userId: string;
      email: string;
      name: string | null;
      note: string;
    }
  | {
      kind: 'review';
      userId: string;
      email: string;
      note: string;
    };

export interface LiteRetirementEmailContent {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function firstNameOf(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0]?.trim() ?? '';
  return first.length > 0 ? first : null;
}

export function buildLiteRetirementEmail(input: {
  name?: string | null;
}): LiteRetirementEmailContent {
  const firstName = firstNameOf(input.name);
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  const greetingHtml = escapeHtml(greeting);
  const pricingUrl = 'https://collabute.ai/pricing';
  const appBillingUrl = 'collabute://settings/billing';

  const subject = 'Update on your Collabute Lite plan';

  const text = [
    greeting,
    '',
    'We are retiring the Collabute Lite plan, so your Lite subscription has been canceled and you will not be charged again.',
    '',
    'Your account is now on the Free plan — unlimited Flow dictation keeps working with no interruption.',
    '',
    'Meeting transcription is now part of Collabute Pro ($29/month), which now includes:',
    '- Unlimited meeting transcriptions (no bot joins your calls)',
    '- 100 minutes/month of Obvee voice assistant',
    '- Unlimited Flow dictation and unlimited AI actions',
    '',
    `Resubscribe to Pro at ${pricingUrl} or open Settings > Billing in the Collabute app (${appBillingUrl}).`,
    '',
    'If you have any questions, just reply to this email.',
    '',
    'The Collabute team',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background-color:#f7f7f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111111;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:16px;padding:36px 32px;border:1px solid #e6e6eb;">
            <tr>
              <td>
                <h1 style="margin:0 0 18px;font-size:24px;line-height:1.3;font-weight:600;color:#111111;">Your Collabute Lite plan has been retired</h1>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#2c2c2e;">${greetingHtml}</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#2c2c2e;">We are retiring the Collabute Lite plan. Your Lite subscription has been canceled immediately, so you will not be charged again.</p>
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#2c2c2e;">Your account is now on the <strong>Free</strong> plan, so <strong>unlimited Flow dictation</strong> keeps working with no interruption.</p>
                <p style="margin:0 0 12px;font-size:16px;line-height:1.6;color:#2c2c2e;">Meeting transcription is now part of <strong>Collabute Pro ($29/month)</strong>, which now includes:</p>
                <ul style="margin:0 0 24px;padding-left:20px;font-size:15px;line-height:1.65;color:#2c2c2e;">
                  <li><strong>Unlimited meetings</strong> transcribed with speaker labels (no bot joins the call)</li>
                  <li><strong>100 minutes/month</strong> of Obvee voice assistant</li>
                  <li>Unlimited Flow dictation and unlimited AI actions</li>
                </ul>
                <p style="margin:0 0 20px;">
                  <a href="${pricingUrl}" style="display:inline-block;background-color:#111111;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 22px;border-radius:999px;">Upgrade to Pro</a>
                </p>
                <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#6e6e73;">You can also open <a href="${appBillingUrl}" style="color:#6b5fc4;text-decoration:underline;">Settings &rarr; Billing</a> directly in the Collabute Mac app.</p>
                <p style="margin:0;font-size:15px;line-height:1.6;color:#2c2c2e;">Questions? Reply to this email and we'll help right away.<br /><br />The Collabute team</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  return (a ?? null) === (b ?? null);
}

function diffValues(
  values: RetireUserBillingValues,
  existing: RetireUserBillingRow,
): Array<keyof RetireUserBillingValues> {
  const keys = Object.keys(values) as Array<keyof RetireUserBillingValues>;
  return keys.filter((key) => !sameValue(values[key], existing[key]));
}

function normalizeExistingTier(value: string | null): PersonalTier | null {
  if (!value) return null;
  if (value === 'free' || value === 'pro' || value === 'enterprise') return value;
  return normalizePersonalTier(value);
}

function matchStripeSubscriptions(
  rows: RetireUserBillingRow[],
  stripeSubscriptions: RetireStripeSubscription[],
): {
  byUser: Map<string, RetireStripeSubscription[]>;
  unmatched: RetireStripeSubscription[];
} {
  const bySubId = new Map<string, RetireUserBillingRow>();
  const byUserId = new Map<string, RetireUserBillingRow>();
  const byCustomerId = new Map<string, RetireUserBillingRow>();

  for (const row of rows) {
    byUserId.set(row.userId, row);
    if (row.stripeSubscriptionId) bySubId.set(row.stripeSubscriptionId, row);
    if (row.stripeCustomerId) byCustomerId.set(row.stripeCustomerId, row);
  }

  const byUser = new Map<string, RetireStripeSubscription[]>();
  const unmatched: RetireStripeSubscription[] = [];

  for (const sub of stripeSubscriptions) {
    const matched =
      bySubId.get(sub.id) ??
      (sub.userId ? byUserId.get(sub.userId) : undefined) ??
      byCustomerId.get(sub.customerId);
    if (!matched) {
      unmatched.push(sub);
      continue;
    }
    const list = byUser.get(matched.userId) ?? [];
    if (!list.some((existing) => existing.id === sub.id)) {
      list.push(sub);
    }
    byUser.set(matched.userId, list);
  }

  return { byUser, unmatched };
}

export function planRetireLiteUltraMigration(input: {
  rows: RetireUserBillingRow[];
  stripeSubscriptions: RetireStripeSubscription[];
  prices: RetireMigrationPrices;
  now: Date;
  skipEmails?: boolean;
  /** True when Stripe was queried; disables DB-only fallback for stale rows. */
  stripeChecked?: boolean;
}): RetireMigrationChange[] {
  const { now, prices, skipEmails = false, stripeChecked = false } = input;
  const litePriceId = prices.litePriceId?.trim() || null;
  const ultraPriceId = prices.ultraPriceId?.trim() || null;
  const proPriceId = prices.proPriceId?.trim() || null;

  const { byUser, unmatched } = matchStripeSubscriptions(input.rows, input.stripeSubscriptions);
  const changes: RetireMigrationChange[] = [];

  const sortedRows = [...input.rows].sort(
    (a, b) => a.email.localeCompare(b.email) || a.userId.localeCompare(b.userId),
  );

  for (const row of sortedRows) {
    const subs = byUser.get(row.userId) ?? [];
    const liveSubs = subs.filter((sub) => LIVE_SUBSCRIPTION_STATUSES.has(sub.status));
    const matchedDbSub = row.stripeSubscriptionId
      ? (subs.find((sub) => sub.id === row.stripeSubscriptionId) ?? null)
      : null;

    const liveLiteSubs = liveSubs.filter((sub) => {
      if (litePriceId && sub.priceId === litePriceId) return true;
      if (!litePriceId && row.currentTier === 'lite' && sub.id === row.stripeSubscriptionId) {
        return true;
      }
      return false;
    });

    const liveUltraSubs = liveSubs.filter((sub) => {
      if (ultraPriceId && sub.priceId === ultraPriceId) return true;
      if (!ultraPriceId && row.currentTier === 'ultra' && sub.id === row.stripeSubscriptionId) {
        return true;
      }
      return false;
    });

    // DB-only fallback ONLY applies when Stripe was not queried (dry run without a Stripe key).
    const hasDbLiveLiteSub =
      !stripeChecked &&
      subs.length === 0 &&
      Boolean(row.stripeSubscriptionId) &&
      Boolean(row.status && LIVE_SUBSCRIPTION_STATUSES.has(row.status)) &&
      (row.currentTier === 'lite' || Boolean(litePriceId && row.stripePriceId === litePriceId));

    const hasDbLiveUltraSub =
      !stripeChecked &&
      subs.length === 0 &&
      Boolean(row.stripeSubscriptionId) &&
      Boolean(row.status && LIVE_SUBSCRIPTION_STATUSES.has(row.status)) &&
      (row.currentTier === 'ultra' || Boolean(ultraPriceId && row.stripePriceId === ultraPriceId));

    const hasLiveLiteSub = liveLiteSubs.length > 0 || hasDbLiveLiteSub;
    const hasLiveUltraSub = liveUltraSubs.length > 0 || hasDbLiveUltraSub;

    const dbRowReferencesLiveLiteSub = Boolean(
      row.stripeSubscriptionId && liveLiteSubs.some((sub) => sub.id === row.stripeSubscriptionId),
    );
    const dbRowIsLite =
      row.currentTier === 'lite' ||
      dbRowReferencesLiveLiteSub ||
      hasDbLiveLiteSub ||
      Boolean(litePriceId && row.stripePriceId === litePriceId);

    const dbRowHasActiveNonLitePaidSub =
      Boolean(row.status && LIVE_SUBSCRIPTION_STATUSES.has(row.status)) &&
      (row.currentTier === 'pro' ||
        row.currentTier === 'ultra' ||
        row.currentTier === 'enterprise') &&
      !dbRowReferencesLiveLiteSub &&
      !(litePriceId && row.stripePriceId === litePriceId);

    const isLiteSub = dbRowIsLite || hasLiveLiteSub;
    const isLiteComp = row.compTier === 'lite';
    const isUltraSub = row.currentTier === 'ultra' || hasLiveUltraSub;
    const isUltraComp = row.compTier === 'ultra';
    const isLegacyLifetime = row.lifetimeTier === 'lite' || row.lifetimeTier === 'ultra';
    const isLegacyPending = row.pendingTier === 'lite' || row.pendingTier === 'ultra';

    if (
      !isLiteSub &&
      !isLiteComp &&
      !isUltraSub &&
      !isUltraComp &&
      !isLegacyLifetime &&
      !isLegacyPending
    ) {
      continue;
    }

    const notes: string[] = [];
    const values: RetireUserBillingValues = {
      currentTier: normalizeExistingTier(row.currentTier) ?? 'free',
      status: row.status,
      stripeSubscriptionId: row.stripeSubscriptionId,
      stripePriceId: row.stripePriceId,
      currentPeriodEnd: row.currentPeriodEnd,
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      pendingTier: normalizeExistingTier(row.pendingTier),
      pendingEffectiveAt: row.pendingEffectiveAt,
      compTier: normalizeExistingTier(row.compTier),
      compUntil: row.compUntil,
      lifetimeTier:
        row.lifetimeTier === 'lite' || row.lifetimeTier === 'ultra'
          ? 'pro'
          : normalizeExistingTier(row.lifetimeTier),
      liteMigratedAt: row.liteMigratedAt,
    };

    // 1. AppSumo lifetime upgrade (never cancel or downgrade; never stamp liteMigratedAt)
    if (isLegacyLifetime) {
      values.lifetimeTier = 'pro';
      notes.push(`AppSumo lifetime ${row.lifetimeTier} -> pro`);
    }

    // 2. Lite retirement
    if (hasLiveLiteSub) {
      for (const sub of liveLiteSubs) {
        changes.push({
          kind: 'cancel_subscription',
          action: 'cancel',
          userId: row.userId,
          email: row.email,
          subscriptionId: sub.id,
          status: sub.status,
          note: dbRowHasActiveNonLitePaidSub
            ? 'retire stray Lite Stripe subscription (preserving active non-Lite DB plan)'
            : 'retire Lite plan: cancel Stripe subscription immediately',
        });
      }
      if (hasDbLiveLiteSub && row.stripeSubscriptionId) {
        changes.push({
          kind: 'cancel_subscription',
          action: 'cancel',
          userId: row.userId,
          email: row.email,
          subscriptionId: row.stripeSubscriptionId,
          status: row.status ?? 'unknown',
          note: 'retire Lite plan: cancel Stripe subscription immediately (from DB row)',
        });
      }
    }

    // Only reset DB subscription columns when the DB row itself holds the Lite
    // sub (or is Free with an unlinked live Lite sub), never when it holds an
    // active Pro/Ultra/Enterprise subscription.
    if (isLiteSub && !dbRowHasActiveNonLitePaidSub) {
      const dbRowWasAlreadyEnded = Boolean(
        (row.status && ENDED_SUBSCRIPTION_STATUSES.has(row.status)) ||
          (matchedDbSub && ENDED_SUBSCRIPTION_STATUSES.has(matchedDbSub.status)),
      );
      const hadSub = Boolean(row.stripeSubscriptionId || liveLiteSubs.length > 0);
      values.currentTier = 'free';
      values.status = hadSub
        ? row.status === 'incomplete_expired' || matchedDbSub?.status === 'incomplete_expired'
          ? 'incomplete_expired'
          : 'canceled'
        : dbRowWasAlreadyEnded
          ? row.status
          : null;
      values.stripeSubscriptionId = null;
      values.stripePriceId = null;
      values.currentPeriodEnd = null;
      values.cancelAtPeriodEnd = false;
      values.pendingTier = null;
      values.pendingEffectiveAt = null;
      notes.push(
        hasLiveLiteSub
          ? 'Lite sub canceled -> free'
          : dbRowWasAlreadyEnded
            ? 'normalized already-ended Lite row -> free'
            : 'Lite row -> free',
      );
    } else if (hasLiveLiteSub && dbRowHasActiveNonLitePaidSub) {
      notes.push('canceled stray Lite sub; kept active non-Lite plan');
    }

    const hasActiveLiteComp =
      isLiteComp && Boolean(row.compUntil && row.compUntil.getTime() > now.getTime());

    if (isLiteComp) {
      values.compTier = null;
      values.compUntil = null;
      notes.push('cleared Lite comp');
    }

    // 3. Ultra migration (switch to Pro $29/mo at renewal)
    if (isUltraSub) {
      const targetUltraSubs =
        liveUltraSubs.length > 0
          ? liveUltraSubs
          : hasDbLiveUltraSub && row.stripeSubscriptionId
            ? [
                {
                  id: row.stripeSubscriptionId,
                  status: row.status ?? 'unknown',
                  customerId: row.stripeCustomerId ?? 'unknown',
                  userId: row.userId,
                  priceId: row.stripePriceId,
                  currentPeriodEnd: row.currentPeriodEnd,
                  scheduleId: null,
                  cancelAtPeriodEnd: row.cancelAtPeriodEnd,
                },
              ]
            : [];

      for (const sub of targetUltraSubs) {
        const effectiveAt = sub.currentPeriodEnd ?? row.currentPeriodEnd;
        const hasSchedule = Boolean(sub.scheduleId);
        const willCancel = Boolean(sub.cancelAtPeriodEnd || row.cancelAtPeriodEnd);

        if (hasSchedule) {
          changes.push({
            kind: 'subscription_schedule',
            action: 'skip',
            userId: row.userId,
            email: row.email,
            subscriptionId: sub.id,
            fromTier: 'ultra',
            toTier: 'pro',
            toPriceId: proPriceId,
            effectiveAt,
            note: `already has schedule ${sub.scheduleId}`,
          });
        } else if (willCancel) {
          changes.push({
            kind: 'subscription_schedule',
            action: 'skip',
            userId: row.userId,
            email: row.email,
            subscriptionId: sub.id,
            fromTier: 'ultra',
            toTier: 'pro',
            toPriceId: proPriceId,
            effectiveAt,
            note: 'subscription already set to cancel at period end',
          });
        } else if (!proPriceId) {
          changes.push({
            kind: 'subscription_schedule',
            action: 'skip',
            userId: row.userId,
            email: row.email,
            subscriptionId: sub.id,
            fromTier: 'ultra',
            toTier: 'pro',
            toPriceId: null,
            effectiveAt,
            note: 'no STRIPE_PRO_MONTHLY_PRICE_ID_V2 configured',
          });
        } else if (!effectiveAt) {
          changes.push({
            kind: 'review',
            userId: row.userId,
            email: row.email,
            note: `Ultra subscription ${sub.id} is missing current_period_end; cannot schedule Pro renewal`,
          });
        } else {
          changes.push({
            kind: 'subscription_schedule',
            action: 'create',
            userId: row.userId,
            email: row.email,
            subscriptionId: sub.id,
            fromTier: 'ultra',
            toTier: 'pro',
            toPriceId: proPriceId,
            effectiveAt,
            note: 'switch Ultra to Pro ($29/mo) at renewal, quantity 1',
          });
        }
      }

      const ultraDbEnded =
        !hasLiveUltraSub &&
        Boolean(
          (row.status && ENDED_SUBSCRIPTION_STATUSES.has(row.status)) ||
            (matchedDbSub && ENDED_SUBSCRIPTION_STATUSES.has(matchedDbSub.status)),
        );

      if (ultraDbEnded) {
        values.currentTier = 'free';
        values.status =
          row.status === 'incomplete_expired' || matchedDbSub?.status === 'incomplete_expired'
            ? 'incomplete_expired'
            : 'canceled';
        values.stripeSubscriptionId = null;
        values.stripePriceId = null;
        values.currentPeriodEnd = null;
        values.cancelAtPeriodEnd = false;
        values.pendingTier = null;
        values.pendingEffectiveAt = null;
        notes.push('normalized already-ended Ultra row -> free');
      } else {
        const primaryUltra = targetUltraSubs[0] ?? null;
        const effectiveAt = primaryUltra?.currentPeriodEnd ?? row.currentPeriodEnd;
        const primaryWillCancel = Boolean(primaryUltra?.cancelAtPeriodEnd || row.cancelAtPeriodEnd);
        values.currentTier = 'pro';
        if (primaryWillCancel) {
          values.pendingTier = null;
          values.pendingEffectiveAt = null;
          notes.push('Ultra canceling at period end -> pro (no renewal schedule)');
        } else {
          values.pendingTier = effectiveAt ? 'pro' : null;
          values.pendingEffectiveAt = effectiveAt;
          notes.push('Ultra -> Pro at renewal');
        }
      }
    }

    if (isUltraComp) {
      values.compTier = 'pro';
      notes.push('Ultra comp -> Pro comp');
    }

    if (isLegacyPending && !isLiteSub && !isUltraSub) {
      if (row.pendingTier === 'lite') {
        values.pendingTier = null;
        values.pendingEffectiveAt = null;
        notes.push('cleared legacy Lite pendingTier');
      } else if (row.pendingTier === 'ultra') {
        values.pendingTier = 'pro';
        notes.push('Ultra pendingTier -> Pro');
      }
    }

    // 4. Stamp liteMigratedAt & schedule Lite resubscribe email ONLY for users
    // who actually lost a live Lite sub or active Lite comp AND land on Free
    // (never for AppSumo lifetime, active Pro/Ultra/Enterprise, or already-ended Lite rows).
    const shouldMarkAndNotifyLite =
      (hasLiveLiteSub || hasActiveLiteComp) &&
      !values.lifetimeTier &&
      !isUltraSub &&
      values.currentTier === 'free';

    if (shouldMarkAndNotifyLite) {
      values.liteMigratedAt = row.liteMigratedAt ?? now;

      if (row.liteMigratedAt) {
        changes.push({
          kind: 'send_email',
          action: 'skip',
          userId: row.userId,
          email: row.email,
          name: row.name,
          note: `already notified (lite_migrated_at=${row.liteMigratedAt.toISOString().slice(0, 10)})`,
        });
      } else if (skipEmails) {
        changes.push({
          kind: 'send_email',
          action: 'skip',
          userId: row.userId,
          email: row.email,
          name: row.name,
          note: 'skipped (--skip-emails)',
        });
      } else if (!row.email.includes('@')) {
        changes.push({
          kind: 'send_email',
          action: 'skip',
          userId: row.userId,
          email: row.email,
          name: row.name,
          note: 'invalid email address',
        });
      } else {
        changes.push({
          kind: 'send_email',
          action: 'send',
          userId: row.userId,
          email: row.email,
          name: row.name,
          note: 'Lite retirement & Pro resubscribe notice',
        });
      }
    }

    const changedFields = diffValues(values, row);
    changes.push({
      kind: 'user_billing',
      action: changedFields.length > 0 ? 'update' : 'unchanged',
      userId: row.userId,
      email: row.email,
      values,
      changedFields,
      note: notes.join('; '),
    });
  }

  for (const sub of unmatched) {
    if (!LIVE_SUBSCRIPTION_STATUSES.has(sub.status)) continue;
    const isLite = Boolean(litePriceId && sub.priceId === litePriceId);
    const isUltra = Boolean(ultraPriceId && sub.priceId === ultraPriceId);
    if (!isLite && !isUltra) continue;
    const planLabel = isLite ? 'Lite' : 'Ultra';
    changes.push({
      kind: 'review',
      userId: sub.userId ?? '-',
      email: '-',
      note: `Live Stripe ${planLabel} subscription ${sub.id} (${sub.status}, customer ${sub.customerId}) has no matching user_billing row`,
    });
  }

  return changes;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

/** A plain-text table of every planned action, for CLI output. */
export function formatRetireMigrationTable(changes: RetireMigrationChange[]): string {
  const header = ['kind', 'action', 'user', 'details'];
  const rows = changes.map((change) => {
    switch (change.kind) {
      case 'cancel_subscription':
        return [
          'cancel_sub',
          change.action,
          change.email,
          `${change.subscriptionId} (${change.status}): ${change.note}`,
        ];
      case 'subscription_schedule':
        return [
          'schedule',
          change.action,
          change.email,
          `${change.subscriptionId} ${change.fromTier} -> ${change.toTier} (${cell(change.toPriceId)}) at ${cell(change.effectiveAt)}: ${change.note}`,
        ];
      case 'user_billing': {
        const v = change.values;
        const details = [
          `tier=${v.currentTier}`,
          v.status ? `status=${v.status}` : null,
          v.compTier ? `comp=${v.compTier} until ${cell(v.compUntil)}` : null,
          v.lifetimeTier ? `lifetime=${v.lifetimeTier}` : null,
          v.pendingTier ? `pending=${v.pendingTier} at ${cell(v.pendingEffectiveAt)}` : null,
          v.liteMigratedAt ? `liteMigratedAt=${cell(v.liteMigratedAt)}` : null,
          change.action === 'update' ? `changed=${change.changedFields.join(',')}` : null,
          change.note ? `(${change.note})` : null,
        ].filter(Boolean);
        return ['user_billing', change.action, change.email, details.join(' ')];
      }
      case 'send_email':
        return ['email', change.action, change.email, change.note];
      case 'review':
        return ['review', 'manual', change.userId, change.note];
    }
  });

  if (rows.length === 0) {
    return 'No Lite, Ultra, or legacy AppSumo rows found. Nothing to migrate.';
  }

  const widths = header.map((title, index) =>
    Math.min(
      index === 3 ? 200 : 40,
      Math.max(title.length, ...rows.map((row) => row[index].length)),
    ),
  );
  const line = (row: string[]) =>
    row
      .map((value, index) => value.padEnd(widths[index]))
      .join(' | ')
      .trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('-+-'), ...rows.map(line)].join('\n');
}
