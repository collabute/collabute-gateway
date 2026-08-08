import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, boolean, jsonb, index } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { organization, user } from './auth';

/**
 * Organization-level settings.
 * Stores configuration for the organization.
 */
export const organizationSettings = pgTable(
  'organization_settings',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Display settings
    displayName: text('display_name'),
    timezone: text('timezone').default('UTC'),
    // Feature flags
    allowMemberInvites: boolean('allow_member_invites').default(false).notNull(),
    requireAdminApproval: boolean('require_admin_approval').default(true).notNull(),
    // Meeting context access
    meetingAutoShareMode: text('meeting_auto_share_mode')
      .$type<'off' | 'organization' | 'selected'>()
      .default('off')
      .notNull(),
    meetingAutoShareUserIds: jsonb('meeting_auto_share_user_ids')
      .$type<string[]>()
      .default([])
      .notNull(),
    defaultTaskDestination: text('default_task_destination')
      .$type<'COLLABUTE' | 'LINEAR' | 'JIRA'>()
      .default('COLLABUTE')
      .notNull(),
    // Metadata
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
);

/**
 * Organization integration settings.
 * Stores per-integration configuration and access rules.
 */
export const organizationIntegrationSettings = pgTable(
  'organization_integration_settings',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    integrationType: text('integration_type').notNull(), // 'linear' | 'slack' | 'google_calendar' | 'gmail'
    // Access control
    enabled: boolean('enabled').default(true).notNull(),
    allowedRoles: jsonb('allowed_roles').$type<string[]>().default(['admin', 'owner']).notNull(),
    // Integration-specific config (e.g., default team, channels)
    config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
    // Installer info for audit
    installedBy: text('installed_by').references(() => user.id, { onDelete: 'set null' }),
    installedAt: timestamp('installed_at'),
    // Metadata
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    orgIntegrationTypeIdx: index('org_integration_type_idx').on(
      table.organizationId,
      table.integrationType,
    ),
  }),
);

/**
 * Activity log for organization-level audit trail.
 * Tracks who did what and when.
 */
export const organizationActivityLog = pgTable(
  'organization_activity_log',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    // Action details
    action: text('action').notNull(), // e.g., 'integration:connect', 'member:invite'
    resourceType: text('resource_type').notNull(), // e.g., 'integration', 'member', 'settings'
    resourceId: text('resource_id'), // ID of affected resource
    // Context
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    // Timestamp
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    activityActorIdx: index('activity_log_actor_id_idx').on(table.actorId),
    activityCreatedIdx: index('activity_log_created_at_idx').on(table.createdAt),
  }),
);

// Relations
export const organizationSettingsRelations = relations(organizationSettings, ({ one }) => ({
  organization: one(organization, {
    fields: [organizationSettings.organizationId],
    references: [organization.id],
  }),
}));

export const organizationIntegrationSettingsRelations = relations(
  organizationIntegrationSettings,
  ({ one }) => ({
    organization: one(organization, {
      fields: [organizationIntegrationSettings.organizationId],
      references: [organization.id],
    }),
    installer: one(user, {
      fields: [organizationIntegrationSettings.installedBy],
      references: [user.id],
    }),
  }),
);

export const organizationActivityLogRelations = relations(organizationActivityLog, ({ one }) => ({
  organization: one(organization, {
    fields: [organizationActivityLog.organizationId],
    references: [organization.id],
  }),
  actor: one(user, {
    fields: [organizationActivityLog.actorId],
    references: [user.id],
  }),
}));

// Types
export type OrganizationSettings = InferSelectModel<typeof organizationSettings>;
export type OrganizationIntegrationSettings = InferSelectModel<
  typeof organizationIntegrationSettings
>;
export type OrganizationActivityLog = InferSelectModel<typeof organizationActivityLog>;
