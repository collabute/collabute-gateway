import { relations } from 'drizzle-orm';
import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { organization } from './auth';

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

export const organizationBillingRelations = relations(organizationBilling, ({ one }) => ({
  organization: one(organization, {
    fields: [organizationBilling.organizationId],
    references: [organization.id],
  }),
}));

export const organizationUsageCountersRelations = relations(
  organizationUsageCounters,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationUsageCounters.organizationId],
      references: [organization.id],
    }),
  }),
);

export type OrganizationBilling = typeof organizationBilling.$inferSelect;
export type OrganizationUsageCounters = typeof organizationUsageCounters.$inferSelect;
