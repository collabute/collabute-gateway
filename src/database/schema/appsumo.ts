import { relations, type InferSelectModel } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { organization, user } from './auth';

/** Our view of an AppSumo license. AppSumo's own status lives in the event log. */
export type AppSumoLicenseStatus = 'inactive' | 'active' | 'deactivated';

/**
 * AppSumo Licensing API v2 licenses. Upgrades and downgrades issue a new
 * license_key that points back through prev_license_key; deal add-ons point at
 * their deal through parent_license_key.
 */
export const appsumoLicenses = pgTable(
  'appsumo_licenses',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    licenseKey: text('license_key').notNull().unique(),
    prevLicenseKey: text('prev_license_key'),
    parentLicenseKey: text('parent_license_key'),
    tier: integer('tier'),
    status: text('status').$type<AppSumoLicenseStatus>().notNull().default('inactive'),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    linkedAt: timestamp('linked_at', { withTimezone: true }),
    /** SHA-256 of the one-time token that links the license after OAuth sign-in. */
    claimTokenHash: text('claim_token_hash'),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    userIdx: index('appsumo_licenses_user_idx').on(table.userId),
    prevLicenseKeyIdx: index('appsumo_licenses_prev_license_key_idx').on(table.prevLicenseKey),
    claimTokenHashIdx: index('appsumo_licenses_claim_token_hash_idx').on(table.claimTokenHash),
  }),
);

/** Every AppSumo webhook delivery we accepted, test events included. */
export const appsumoLicenseEvents = pgTable(
  'appsumo_license_events',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    licenseKey: text('license_key').notNull(),
    event: text('event').notNull(),
    test: boolean('test').notNull().default(false),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    licenseKeyIdx: index('appsumo_license_events_license_key_idx').on(
      table.licenseKey,
      table.receivedAt,
    ),
  }),
);

export const appsumoLicensesRelations = relations(appsumoLicenses, ({ one }) => ({
  user: one(user, { fields: [appsumoLicenses.userId], references: [user.id] }),
  organization: one(organization, {
    fields: [appsumoLicenses.organizationId],
    references: [organization.id],
  }),
}));

export type AppSumoLicense = InferSelectModel<typeof appsumoLicenses>;
export type AppSumoLicenseEvent = InferSelectModel<typeof appsumoLicenseEvents>;
