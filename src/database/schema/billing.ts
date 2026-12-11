import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { organization, user } from './auth';

export const organizationBilling = pgTable(
  'organization_billing',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    status: text('status'),
    currentTier: text('current_tier').notNull().default('free'),
    billingInterval: text('billing_interval'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    stripePriceId: text('stripe_price_id'),
    seatQuantity: integer('seat_quantity'),
    pendingTier: text('pending_tier'),
    pendingInterval: text('pending_interval'),
    pendingEffectiveAt: timestamp('pending_effective_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgIdx: index('organization_billing_org_idx').on(table.organizationId),
    stripeCustomerIdx: index('organization_billing_stripe_customer_idx').on(table.stripeCustomerId),
  }),
);

export const organizationUsageCounters = pgTable(
  'organization_usage_counters',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    meetingsUsed: integer('meetings_used').notNull().default(0),
    aiActionsUsed: integer('ai_actions_used').notNull().default(0),
    captureSessionsUsed: integer('capture_sessions_used').notNull().default(0),
    captureMinutesUsed: integer('capture_minutes_used').notNull().default(0),
    periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
    periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgIdx: index('organization_usage_counters_org_idx').on(table.organizationId),
  }),
);

/**
 * Durable once-per-day claims for member-initiated billing upgrade requests.
 * The unique key is the concurrency boundary: only one request from a member
 * in a workspace can win a UTC-day bucket, regardless of process count.
 */
export const billingUpgradeRequests = pgTable(
  'billing_upgrade_requests',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requesterId: text('requester_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    cooldownBucket: timestamp('cooldown_bucket', { withTimezone: true }).notNull(),
    targetTier: text('target_tier').notNull(),
    feature: text('feature'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    orgRequesterBucketUidx: uniqueIndex('billing_upgrade_requests_org_requester_bucket_uidx').on(
      table.organizationId,
      table.requesterId,
      table.cooldownBucket,
    ),
    orgCreatedAtIdx: index('billing_upgrade_requests_org_created_at_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  }),
);

export const billingUpgradeRequestDeliveries = pgTable(
  'billing_upgrade_request_deliveries',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    requestId: text('request_id')
      .notNull()
      .references(() => billingUpgradeRequests.id, { onDelete: 'cascade' }),
    recipientUserId: text('recipient_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    notificationId: text('notification_id').notNull(),
    status: text('status').notNull().default('PENDING'),
    attemptCount: integer('attempt_count').notNull().default(0),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    requestRecipientUidx: uniqueIndex(
      'billing_upgrade_request_deliveries_request_recipient_uidx',
    ).on(table.requestId, table.recipientUserId),
    notificationUidx: uniqueIndex('billing_upgrade_request_deliveries_notification_uidx').on(
      table.notificationId,
    ),
    requestStatusIdx: index('billing_upgrade_request_deliveries_request_status_idx').on(
      table.requestId,
      table.status,
    ),
    leaseIdx: index('billing_upgrade_request_deliveries_lease_idx').on(table.leaseExpiresAt),
  }),
);

export const organizationBillingRelations = relations(organizationBilling, ({ one }) => ({
  organization: one(organization, {
    fields: [organizationBilling.organizationId],
    references: [organization.id],
  }),
}));

export const userDictationUsage = pgTable('user_dictation_usage', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  wordsUsed: integer('words_used').notNull().default(0),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const organizationUsageCountersRelations = relations(
  organizationUsageCounters,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationUsageCounters.organizationId],
      references: [organization.id],
    }),
  }),
);

export const billingUpgradeRequestsRelations = relations(
  billingUpgradeRequests,
  ({ one, many }) => ({
    organization: one(organization, {
      fields: [billingUpgradeRequests.organizationId],
      references: [organization.id],
    }),
    requester: one(user, {
      fields: [billingUpgradeRequests.requesterId],
      references: [user.id],
    }),
    deliveries: many(billingUpgradeRequestDeliveries),
  }),
);

export const billingUpgradeRequestDeliveriesRelations = relations(
  billingUpgradeRequestDeliveries,
  ({ one }) => ({
    request: one(billingUpgradeRequests, {
      fields: [billingUpgradeRequestDeliveries.requestId],
      references: [billingUpgradeRequests.id],
    }),
    recipient: one(user, {
      fields: [billingUpgradeRequestDeliveries.recipientUserId],
      references: [user.id],
    }),
  }),
);

/**
 * Personal plans (BILLING_V2): one Stripe customer and subscription per user.
 * `current_tier` is what Stripe bills; `comp_tier` until `comp_until` is a
 * complimentary plan (migration grants) and wins while it is higher.
 * `lifetime_tier` is a grant that is never billed and never expires (AppSumo);
 * it also wins while it is higher.
 */
export const userBilling = pgTable(
  'user_billing',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: 'cascade' }),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    status: text('status'),
    currentTier: text('current_tier').notNull().default('free'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    stripePriceId: text('stripe_price_id'),
    pendingTier: text('pending_tier'),
    pendingEffectiveAt: timestamp('pending_effective_at', { withTimezone: true }),
    trialUsedAt: timestamp('trial_used_at', { withTimezone: true }),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    compTier: text('comp_tier'),
    compUntil: timestamp('comp_until', { withTimezone: true }),
    lifetimeTier: text('lifetime_tier'),
    liteMigratedAt: timestamp('lite_migrated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    stripeCustomerIdx: index('user_billing_stripe_customer_idx').on(table.stripeCustomerId),
    stripeSubscriptionIdx: index('user_billing_stripe_subscription_idx').on(
      table.stripeSubscriptionId,
    ),
  }),
);

/** Per-user usage for the current billing period (Stripe period, else UTC month). */
export const userUsageCounters = pgTable('user_usage_counters', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: 'cascade' }),
  meetingsUsed: integer('meetings_used').notNull().default(0),
  aiActionsUsed: integer('ai_actions_used').notNull().default(0),
  obveeSecondsUsed: integer('obvee_seconds_used').notNull().default(0),
  captureMinutesUsed: integer('capture_minutes_used').notNull().default(0),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/** One row per metered Obvee voice event; the unique key makes metering idempotent. */
export const obveeUsageEvents = pgTable(
  'obvee_usage_events',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    eventKey: text('event_key').notNull(),
    seconds: integer('seconds').notNull(),
    /** 'voice_turn' | 'tts' | 'agent_job' */
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    userEventUidx: uniqueIndex('obvee_usage_events_user_event_uidx').on(
      table.userId,
      table.eventKey,
    ),
    userCreatedAtIdx: index('obvee_usage_events_user_created_at_idx').on(
      table.userId,
      table.createdAt,
    ),
  }),
);

/**
 * Obvee credit balance as an append-only ledger (balance = sum of deltas).
 * Purchases are keyed on the Checkout Session so a webhook retry can't grant twice.
 */
export const obveeCreditLedger = pgTable(
  'obvee_credit_ledger',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    deltaSeconds: integer('delta_seconds').notNull(),
    /** 'purchase' | 'usage' | 'adjustment' */
    reason: text('reason').notNull(),
    stripeCheckoutSessionId: text('stripe_checkout_session_id').unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    userIdx: index('obvee_credit_ledger_user_idx').on(table.userId),
  }),
);

export type UserBilling = typeof userBilling.$inferSelect;
export type UserUsageCounters = typeof userUsageCounters.$inferSelect;
export type ObveeUsageEvent = typeof obveeUsageEvents.$inferSelect;
export type ObveeCreditLedgerEntry = typeof obveeCreditLedger.$inferSelect;

export type OrganizationBilling = typeof organizationBilling.$inferSelect;
export type OrganizationUsageCounters = typeof organizationUsageCounters.$inferSelect;
export type BillingUpgradeRequest = typeof billingUpgradeRequests.$inferSelect;
export type BillingUpgradeRequestDelivery = typeof billingUpgradeRequestDeliveries.$inferSelect;
