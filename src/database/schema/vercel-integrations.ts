import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const vercelInstallations = pgTable(
  'vercel_installations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    configurationId: text('configuration_id').notNull(),
    teamId: text('team_id'),
    source: text('source'),
    installedBy: text('installed_by').references(() => user.id, { onDelete: 'set null' }),
    installedAt: timestamp('installed_at').defaultNow().notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    configurationIdUid: uniqueIndex('vercel_installations_configuration_id_uidx').on(
      table.configurationId,
    ),
    organizationConfigurationIdx: index('vercel_installations_org_configuration_idx').on(
      table.organizationId,
      table.configurationId,
    ),
    organizationIdx: index('vercel_installations_org_idx').on(table.organizationId),
  }),
);

export const vercelPendingLinks = pgTable(
  'vercel_pending_links',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    configurationId: text('configuration_id'),
    teamId: text('team_id'),
    source: text('source'),
    nextUrl: text('next_url'),
    encryptedPayload: text('encrypted_payload').notNull(),
    status: text('status').default('pending').notNull(),
    claimedBy: text('claimed_by').references(() => user.id, { onDelete: 'set null' }),
    claimedOrganizationId: text('claimed_organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    claimedAt: timestamp('claimed_at'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    statusExpiresIdx: index('vercel_pending_links_status_expires_idx').on(
      table.status,
      table.expiresAt,
    ),
    configurationIdx: index('vercel_pending_links_configuration_idx').on(table.configurationId),
  }),
);

export const vercelInstallationsRelations = relations(vercelInstallations, ({ one }) => ({
  organization: one(organization, {
    fields: [vercelInstallations.organizationId],
    references: [organization.id],
  }),
  installer: one(user, {
    fields: [vercelInstallations.installedBy],
    references: [user.id],
  }),
}));

export const vercelPendingLinksRelations = relations(vercelPendingLinks, ({ one }) => ({
  claimant: one(user, {
    fields: [vercelPendingLinks.claimedBy],
    references: [user.id],
  }),
  claimedOrganization: one(organization, {
    fields: [vercelPendingLinks.claimedOrganizationId],
    references: [organization.id],
  }),
}));

export type VercelInstallation = InferSelectModel<typeof vercelInstallations>;
export type VercelPendingLink = InferSelectModel<typeof vercelPendingLinks>;
