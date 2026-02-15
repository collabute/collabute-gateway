import { pgTable, text, timestamp, index, jsonb } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { organizations, users } from './auth';

// Feedback integration provider types
export type FeedbackProviderType =
  | 'canny'
  | 'uservoice'
  | 'intercom'
  | 'zendesk'
  | 'typeform'
  | 'surveymonkey'
  | 'github';

// Sync status
export type FeedbackSyncStatus = 'active' | 'paused' | 'error';

// Provider-specific configuration types
export interface CannyConfig {
  boardId?: string;
  boardName?: string;
  apiKey?: string;
}

export interface IntercomConfig {
  workspaceId?: string;
  appId?: string;
  conversationTypes?: string[];
}

export interface ZendeskConfig {
  subdomain: string;
  ticketViews?: string[];
}

export interface GitHubConfig {
  owner: string;
  repo: string;
  labelFilter?: string[];
}

export type FeedbackIntegrationConfig =
  | CannyConfig
  | IntercomConfig
  | ZendeskConfig
  | GitHubConfig
  | Record<string, unknown>;

// Feedback integrations table - stores connections to external feedback systems
export const feedbackIntegrations = pgTable(
  'feedback_integrations',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Integration type
    providerType: text('provider_type').notNull().$type<FeedbackProviderType>(),

    // OAuth tokens (should be encrypted in practice)
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),

    // Provider-specific config
    config: jsonb('config').$type<FeedbackIntegrationConfig>(),

    // Sync status
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastSyncItemCount: text('last_sync_item_count'),
    syncStatus: text('sync_status').notNull().default('active').$type<FeedbackSyncStatus>(),
    syncError: text('sync_error'),

    // Webhook/subscription IDs for real-time updates
    webhookId: text('webhook_id'),
    webhookSecret: text('webhook_secret'),
    subscriptionId: text('subscription_id'),

    // Display info
    displayName: text('display_name'), // User-friendly name for this connection
    description: text('description'),

    organizationId: text('organization_id').notNull(),
    userId: text('user_id').notNull(), // Who connected it
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgProviderIdx: index('feedback_integrations_org_provider_idx').on(
      table.organizationId,
      table.providerType,
    ),
    syncStatusIdx: index('feedback_integrations_sync_status_idx').on(table.syncStatus),
    userIdx: index('feedback_integrations_user_idx').on(table.userId),
  }),
);

export const feedbackIntegrationsRelations = relations(feedbackIntegrations, ({ one }) => ({
  organization: one(organizations, {
    fields: [feedbackIntegrations.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [feedbackIntegrations.userId],
    references: [users.id],
  }),
}));

// TypeScript types
export type FeedbackIntegration = typeof feedbackIntegrations.$inferSelect;
export type NewFeedbackIntegration = typeof feedbackIntegrations.$inferInsert;
