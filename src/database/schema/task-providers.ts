import { relations } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { taskProviderTypeEnum } from './enums';
import { organizations, users } from './auth';
import { createId } from './utils';

// Generic provider connection per organization (supports Linear, Jira, etc.)
export const taskProviderConnections = pgTable(
  'task_provider_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    providerType: taskProviderTypeEnum('provider_type').notNull(),

    // Provider-specific workspace/organization ID
    providerWorkspaceId: text('provider_workspace_id').notNull(),
    providerWorkspaceName: text('provider_workspace_name').notNull(),

    // OAuth tokens (encrypted at rest)
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),

    // Webhook configuration
    webhookSecret: text('webhook_secret'),
    webhookId: text('webhook_id'),

    // Default project/team for task creation
    defaultProjectId: text('default_project_id'),
    defaultProjectName: text('default_project_name'),

    // Sync settings
    syncEnabled: boolean('sync_enabled').notNull().default(true),
    lastFullSyncAt: timestamp('last_full_sync_at', { withTimezone: true }),
    syncInProgress: boolean('sync_in_progress').notNull().default(false),
    syncStartedAt: timestamp('sync_started_at', { withTimezone: true }),
    lastSyncError: text('last_sync_error'),
    lastSyncSucceededAt: timestamp('last_sync_succeeded_at', { withTimezone: true }),

    // Who installed the integration
    installerUserId: text('installer_user_id'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // One connection per provider per organization
    organizationId: text('organization_id').notNull(),
  },
  (table) => ({
    orgProviderUnique: unique('task_provider_connections_org_provider').on(
      table.organizationId,
      table.providerType,
    ),
    orgIdIdx: index('task_provider_connections_org_id_idx').on(table.organizationId),
    providerTypeIdx: index('task_provider_connections_provider_type_idx').on(table.providerType),
  }),
);

export const taskProviderConnectionsRelations = relations(
  taskProviderConnections,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [taskProviderConnections.organizationId],
      references: [organizations.id],
    }),
    installer: one(users, {
      fields: [taskProviderConnections.installerUserId],
      references: [users.id],
    }),
    userMappings: many(providerUserMappings),
  }),
);

// Map platform users to provider users (Linear user, Jira user, etc.)
export const providerUserMappings = pgTable(
  'provider_user_mappings',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Provider user info
    providerUserId: text('provider_user_id').notNull(),
    providerEmail: text('provider_email'),
    providerDisplayName: text('provider_display_name'),

    // Match confidence (0.0-1.0) from auto-matching
    matchConfidence: text('match_confidence'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // Foreign keys
    userId: text('user_id').notNull(),
    connectionId: text('connection_id').notNull(),
  },
  (table) => ({
    userIdIdx: index('provider_user_mappings_user_id_idx').on(table.userId),
    providerUserIdIdx: index('provider_user_mappings_provider_user_id_idx').on(
      table.providerUserId,
    ),
    userConnectionUnique: unique('provider_user_mappings_user_connection').on(
      table.userId,
      table.connectionId,
    ),
    // One provider identity maps to exactly one Collabute user per connection —
    // without this, heuristic user-matching can map two Collabute accounts to
    // the same provider user and fan every task notification out in duplicate.
    connectionProviderUserUnique: unique('provider_user_mappings_connection_provider_user').on(
      table.connectionId,
      table.providerUserId,
    ),
  }),
);

export const providerUserMappingsRelations = relations(providerUserMappings, ({ one }) => ({
  user: one(users, {
    fields: [providerUserMappings.userId],
    references: [users.id],
  }),
  connection: one(taskProviderConnections, {
    fields: [providerUserMappings.connectionId],
    references: [taskProviderConnections.id],
  }),
}));
