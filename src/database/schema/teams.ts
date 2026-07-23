import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { createId } from './utils';

// Microsoft Teams tenant installation — one row per organization.
// App-only Graph tokens are fetched per request, so only tenant identity
// and Bot Framework routing data is stored.
export const teamsTenants = pgTable(
  'teams_tenants',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantId: text('tenant_id').notNull().unique(),
    tenantName: text('tenant_name'),
    serviceUrl: text('service_url'),
    botId: text('bot_id'),
    grantedRscScopes: text('granted_rsc_scopes').array(),
    adminConsentGrantedAt: timestamp('admin_consent_granted_at', {
      withTimezone: true,
    }),
    installerUserId: text('installer_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    organizationId: text('organization_id').notNull().unique(),
  },
  (table) => ({
    tenantIdIdx: index('teams_tenants_tenant_id_idx').on(table.tenantId),
  }),
);

export const teamsTenantsRelations = relations(teamsTenants, ({ many }) => ({
  identities: many(teamsIdentities),
  channels: many(teamsChannels),
}));

export const teamsIdentities = pgTable(
  'teams_identities',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    aadUserId: text('aad_user_id').notNull(),
    teamsDisplayName: text('teams_display_name'),
    teamsEmail: text('teams_email'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    userId: text('user_id').notNull().unique(),
    tenantRecordId: text('tenant_record_id').notNull(),
  },
  (table) => ({
    aadUserIdIdx: index('teams_identities_aad_user_id_idx').on(table.aadUserId),
    userTenantUnique: unique('teams_identities_user_tenant_unique').on(
      table.aadUserId,
      table.tenantRecordId,
    ),
  }),
);

export const teamsIdentitiesRelations = relations(
  teamsIdentities,
  ({ one }) => ({
    tenant: one(teamsTenants, {
      fields: [teamsIdentities.tenantRecordId],
      references: [teamsTenants.id],
    }),
  }),
);

export const teamsChannels = pgTable(
  'teams_channels',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    teamId: text('team_id').notNull(),
    teamName: text('team_name'),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name').notNull(),
    channelType: text('channel_type').notNull().default('standard'),
    appInstalled: boolean('app_installed').notNull().default(false),
    tenantRecordId: text('tenant_record_id').notNull(),
  },
  (table) => ({
    channelTenantUnique: unique('teams_channels_channel_tenant_unique').on(
      table.channelId,
      table.tenantRecordId,
    ),
    teamIdx: index('teams_channels_team_idx').on(
      table.tenantRecordId,
      table.teamId,
    ),
  }),
);

export const teamsChannelsRelations = relations(teamsChannels, ({ one }) => ({
  tenant: one(teamsTenants, {
    fields: [teamsChannels.tenantRecordId],
    references: [teamsTenants.id],
  }),
}));

export const teamsChannelMonitors = pgTable(
  'teams_channel_monitors',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    teamId: text('team_id').notNull(),
    teamName: text('team_name'),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name'),
    isActive: boolean('is_active').notNull().default(true),
    filterKeywords: text('filter_keywords').array(),
    monitorThreads: boolean('monitor_threads').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgIdx: index('teams_channel_monitors_org_idx').on(table.organizationId),
    orgChannelUnique: unique('teams_channel_monitors_org_channel_unique').on(
      table.organizationId,
      table.channelId,
    ),
  }),
);

export const teamsMessageBuffer = pgTable(
  'teams_message_buffer',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    tenantRecordId: text('tenant_record_id').notNull(),
    teamId: text('team_id'),
    channelId: text('channel_id').notNull(),
    replyToId: text('reply_to_id'),
    messageId: text('message_id').notNull(),
    aadUserId: text('aad_user_id').notNull(),
    text: text('text').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    processed: boolean('processed').notNull().default(false),
    batchId: text('batch_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    bufferProcessIdx: index('teams_message_buffer_process_idx').on(
      table.tenantRecordId,
      table.processed,
      table.createdAt,
    ),
    batchIdx: index('teams_message_buffer_batch_idx').on(table.batchId),
  }),
);

export const teamsMessageThreads = pgTable(
  'teams_message_threads',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    teamId: text('team_id'),
    channelId: text('channel_id').notNull(),
    messageId: text('message_id').notNull(),
    replyToId: text('reply_to_id'),
    lastReplyId: text('last_reply_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    tenantRecordId: text('tenant_record_id').notNull(),
    taskId: text('task_id'),
    meetingId: text('meeting_id'),
  },
  (table) => ({
    tenantChannelIdx: index('teams_message_threads_tenant_channel_idx').on(
      table.tenantRecordId,
      table.channelId,
    ),
    messageIdIdx: index('teams_message_threads_message_id_idx').on(
      table.messageId,
    ),
    channelMessageUnique: unique(
      'teams_message_threads_channel_message_unique',
    ).on(table.channelId, table.messageId, table.tenantRecordId),
  }),
);

export const teamsSuggestions = pgTable(
  'teams_suggestions',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    userId: text('user_id').notNull(),
    trigger: text('trigger').notNull(),
    contextType: text('context_type').notNull(),
    contextId: text('context_id').notNull(),
    suggestionType: text('suggestion_type').notNull(),
    recipientId: text('recipient_id').notNull(),
    recipientName: text('recipient_name').notNull(),
    recipientType: text('recipient_type').notNull(),
    message: text('message').notNull(),
    messageCard: jsonb('message_card'),
    status: text('status').notNull().default('pending'),
    relevanceScore: real('relevance_score').notNull().default(0.5),
    aiReasoning: text('ai_reasoning'),
    metadata: jsonb('metadata').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    actedAt: timestamp('acted_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    userStatusIdx: index('teams_suggestions_user_status_idx').on(
      table.userId,
      table.status,
    ),
    contextIdx: index('teams_suggestions_context_idx').on(
      table.contextType,
      table.contextId,
    ),
    orgIdx: index('teams_suggestions_org_idx').on(table.organizationId),
    expiresIdx: index('teams_suggestions_expires_idx').on(table.expiresAt),
  }),
);

export const teamsProactiveMarkers = pgTable(
  'teams_proactive_markers',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    proactiveType: text('proactive_type').notNull(),
    contextId: text('context_id').notNull(),
    recipientId: text('recipient_id').notNull(),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    uniqueMarker: unique('teams_proactive_markers_unique').on(
      table.organizationId,
      table.proactiveType,
      table.contextId,
      table.recipientId,
    ),
    expiresIdx: index('teams_proactive_markers_expires_idx').on(table.expiresAt),
  }),
);

export const teamsProactiveFollowups = pgTable(
  'teams_proactive_followups',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    originSuggestionId: text('origin_suggestion_id').notNull(),
    originMessageId: text('origin_message_id').notNull(),
    originChannelId: text('origin_channel_id').notNull(),
    recipientId: text('recipient_id').notNull(),
    recipientType: text('recipient_type').notNull(),
    hasReply: boolean('has_reply').notNull().default(false),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    followUpGeneratedAt: timestamp('follow_up_generated_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    uniqueOrigin: unique('teams_proactive_followups_origin_unique').on(
      table.organizationId,
      table.originMessageId,
    ),
    replyIdx: index('teams_proactive_followups_reply_idx').on(
      table.organizationId,
      table.hasReply,
      table.lastCheckedAt,
    ),
  }),
);
