import { type InferSelectModel } from 'drizzle-orm';
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

/**
 * A partner the founder signs up in the admin panel. They share collabute.ai/a/<code>
 * and earn `commissionPercent` of what each workspace they bring in pays, for
 * `commissionMonths` months from that workspace's first payment.
 */
export const affiliates = pgTable(
  'affiliates',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text('name').notNull(),
    // They sign in with this address to reach their dashboard.
    email: text('email').notNull().unique(),
    code: text('code').notNull().unique(),
    commissionPercent: integer('commission_percent').notNull().default(25),
    commissionMonths: integer('commission_months').notNull().default(12),
    // Flat amount (USD cents) per referred person who dictates their first 2,000 Flow words. 0 = off.
    bountyCents: integer('bounty_cents').notNull().default(0),
    // active | paused. Paused links stop attributing new signups; earned commissions continue.
    status: text('status').notNull().default('active'),
    // The signed-in session's user id, set on their first dashboard visit. No foreign
    // key: a partner who never set up a workspace may not have a provisioned user row.
    userId: text('user_id'),
    clickCount: integer('click_count').notNull().default(0),
    // Express account on the Connect platform account (not the Managed Payments account).
    stripeAccountId: text('stripe_account_id').unique(),
    stripePayoutsReady: boolean('stripe_payouts_ready').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userIdx: index('affiliates_user_idx').on(table.userId),
  }),
);

/** A workspace that signed up through an affiliate link. One affiliate per workspace. */
export const affiliateReferrals = pgTable(
  'affiliate_referrals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    affiliateId: text('affiliate_id')
      .notNull()
      .references(() => affiliates.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    referredUserId: text('referred_user_id').references(() => user.id, { onDelete: 'set null' }),
    // Commissions run for the affiliate's `commissionMonths` from this date.
    firstPaidAt: timestamp('first_paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgUidx: uniqueIndex('affiliate_referrals_org_uidx').on(table.organizationId),
    affiliateIdx: index('affiliate_referrals_affiliate_idx').on(table.affiliateId),
  }),
);

/**
 * One row per paid invoice (kind `commission`), plus negative rows when that invoice
 * is refunded or lost in a dispute (kind `reversal`). Amounts are USD cents.
 * A row can be withdrawn once `availableAt` has passed and it isn't on a payout.
 */
export const affiliateCommissions = pgTable(
  'affiliate_commissions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    affiliateId: text('affiliate_id')
      .notNull()
      .references(() => affiliates.id, { onDelete: 'cascade' }),
    referralId: text('referral_id')
      .notNull()
      .references(() => affiliateReferrals.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').notNull(),
    stripeInvoiceId: text('stripe_invoice_id').notNull(),
    kind: text('kind').notNull().default('commission'),
    // For reversals: the cumulative refunded amount this row brings the invoice up to.
    // Part of the unique key, so a retried refund event can't reverse twice.
    refundedThroughCents: integer('refunded_through_cents').notNull().default(0),
    baseCents: integer('base_cents').notNull(),
    amountCents: integer('amount_cents').notNull(),
    commissionPercent: integer('commission_percent').notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
    payoutId: text('payout_id').references(() => affiliatePayouts.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    invoiceKindUidx: uniqueIndex('affiliate_commissions_invoice_kind_uidx').on(
      table.stripeInvoiceId,
      table.kind,
      table.refundedThroughCents,
    ),
    affiliateIdx: index('affiliate_commissions_affiliate_idx').on(table.affiliateId),
    payoutIdx: index('affiliate_commissions_payout_idx').on(table.payoutId),
  }),
);

/** A withdrawal request: requested → paid, or rejected (its commissions go back to the balance). */
export const affiliatePayouts = pgTable(
  'affiliate_payouts',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    affiliateId: text('affiliate_id')
      .notNull()
      .references(() => affiliates.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull().default('requested'),
    // stripe | manual, set when paid.
    method: text('method'),
    stripeTransferId: text('stripe_transfer_id'),
    note: text('note'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (table) => ({
    affiliateIdx: index('affiliate_payouts_affiliate_idx').on(table.affiliateId),
    statusIdx: index('affiliate_payouts_status_idx').on(table.status),
  }),
);

export type Affiliate = InferSelectModel<typeof affiliates>;
export type AffiliateReferral = InferSelectModel<typeof affiliateReferrals>;
export type AffiliateCommission = InferSelectModel<typeof affiliateCommissions>;
export type AffiliatePayout = InferSelectModel<typeof affiliatePayouts>;
