import { relations } from 'drizzle-orm';
import { boolean, index, jsonb, pgTable, real, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

export const slackWorkspaces = pgTable(
  'slack_workspaces',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    teamId: text('team_id').notNull().unique(),
    teamName: text('team_name').notNull(),
    accessToken: text('access_token').notNull(),
    grantedBotScopes: text('granted_bot_scopes').array(),
    canReadPublicChannels: boolean('can_read_public_channels'),
    canReadPrivateChannels: boolean('can_read_private_channels'),
    capabilitiesSyncedAt: timestamp('capabilities_synced_at', { withTimezone: true }),

    botUserId: text('bot_user_id').notNull(),
    installerUserId: text('installer_user_id'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    organizationId: text('organization_id').notNull().unique(),
  },
  (table) => ({
    teamIdIdx: index('slack_workspaces_team_id_idx').on(table.teamId),
  }),
);

export const slackWorkspacesRelations = relations(slackWorkspaces, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [slackWorkspaces.organizationId],
    references: [organizations.id],
  }),
  identities: many(slackIdentities),
  channels: many(slackChannels),
}));

export const slackIdentities = pgTable(
  'slack_identities',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    slackUserId: text('slack_user_id').notNull(),
    slackUsername: text('slack_username'),
    slackEmail: text('slack_email'),
    slackDisplayName: text('slack_display_name'),
    slackAvatar: text('slack_avatar'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    userId: text('user_id').notNull().unique(),
    workspaceId: text('workspace_id').notNull(),
  },
  (table) => ({
    slackUserIdIdx: index('slack_identities_slack_user_id_idx').on(table.slackUserId),
    userWorkspaceUnique: unique('slack_identities_user_workspace_unique').on(
      table.slackUserId,
      table.workspaceId,
    ),
  }),
);

export const slackIdentitiesRelations = relations(slackIdentities, ({ one }) => ({
  user: one(users, {
    fields: [slackIdentities.userId],
    references: [users.id],
  }),
  workspace: one(slackWorkspaces, {
    fields: [slackIdentities.workspaceId],
    references: [slackWorkspaces.id],
  }),
}));

export const slackChannels = pgTable(
  'slack_channels',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name').notNull(),
    isPrivate: boolean('is_private').notNull().default(false),

    workspaceId: text('workspace_id').notNull(),
  },
  (table) => ({
    channelWorkspaceUnique: unique('slack_channels_channel_workspace_unique').on(
      table.channelId,
      table.workspaceId,
    ),
  }),
);

export const slackChannelsRelations = relations(slackChannels, ({ one }) => ({
  workspace: one(slackWorkspaces, {
    fields: [slackChannels.workspaceId],
    references: [slackWorkspaces.id],
  }),
}));

// Per-organization channel monitoring configuration
export const slackChannelMonitors = pgTable(
  'slack_channel_monitors',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name'),
    isActive: boolean('is_active').notNull().default(true),
    filterKeywords: text('filter_keywords').array(),
    monitorThreads: boolean('monitor_threads').notNull().default(true),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgIdx: index('slack_channel_monitors_org_idx').on(table.organizationId),
    orgChannelUnique: unique('slack_channel_monitors_org_channel_unique').on(
      table.organizationId,
      table.channelId,
    ),
  }),
);

export const slackChannelMonitorsRelations = relations(slackChannelMonitors, ({ one }) => ({
  organization: one(organizations, {
    fields: [slackChannelMonitors.organizationId],
    references: [organizations.id],
  }),
}));

// Message buffer for 15-minute batch AI evaluation
export const slackMessageBuffer = pgTable(
  'slack_message_buffer',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    workspaceId: text('workspace_id').notNull(),
    channelId: text('channel_id').notNull(),
    threadTs: text('thread_ts'),
    messageTs: text('message_ts').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    text: text('text').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    processed: boolean('processed').notNull().default(false),
    batchId: text('batch_id'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    bufferProcessIdx: index('slack_message_buffer_process_idx').on(
      table.workspaceId,
      table.processed,
      table.createdAt,
    ),
    batchIdx: index('slack_message_buffer_batch_idx').on(table.batchId),
  }),
);

export const slackMessageBufferRelations = relations(slackMessageBuffer, ({ one }) => ({
  workspace: one(slackWorkspaces, {
    fields: [slackMessageBuffer.workspaceId],
    references: [slackWorkspaces.id],
  }),
}));

// Track Slack message threads for bidirectional sync
export const slackMessageThreads = pgTable(
  'slack_message_threads',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    channelId: text('channel_id').notNull(),
    messageTs: text('message_ts').notNull(),
    threadTs: text('thread_ts'),
    lastReplyTs: text('last_reply_ts'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    workspaceId: text('workspace_id').notNull(),
    taskId: text('task_id'),
    meetingId: text('meeting_id'),
  },
  (table) => ({
    workspaceChannelIdx: index('slack_message_threads_workspace_channel_idx').on(
      table.workspaceId,
      table.channelId,
    ),
    messageTsIdx: index('slack_message_threads_message_ts_idx').on(table.messageTs),
    channelMessageUnique: unique('slack_message_threads_channel_message_unique').on(
      table.channelId,
      table.messageTs,
      table.workspaceId,
    ),
  }),
);

export const slackMessageThreadsRelations = relations(slackMessageThreads, ({ one }) => ({
  workspace: one(slackWorkspaces, {
    fields: [slackMessageThreads.workspaceId],
    references: [slackWorkspaces.id],
  }),
}));

// Slack suggestions for proactive sharing
export const slackSuggestions = pgTable(
  'slack_suggestions',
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
    messageBlocks: jsonb('message_blocks'),

    status: text('status').notNull().default('pending'),
    relevanceScore: real('relevance_score').notNull().default(0.5),
    aiReasoning: text('ai_reasoning'),

    metadata: jsonb('metadata').notNull().default({}),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    actedAt: timestamp('acted_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    userStatusIdx: index('slack_suggestions_user_status_idx').on(table.userId, table.status),
    contextIdx: index('slack_suggestions_context_idx').on(table.contextType, table.contextId),
    orgIdx: index('slack_suggestions_org_idx').on(table.organizationId),
    expiresIdx: index('slack_suggestions_expires_idx').on(table.expiresAt),
  }),
);

export const slackSuggestionsRelations = relations(slackSuggestions, ({ one }) => ({
  organization: one(organizations, {
    fields: [slackSuggestions.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [slackSuggestions.userId],
    references: [users.id],
  }),
}));

// Durable dedupe/throttle markers for proactive Slack features.
export const slackProactiveMarkers = pgTable(
  'slack_proactive_markers',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    proactiveType: text('proactive_type').notNull(),
    contextId: text('context_id').notNull(),
    recipientId: text('recipient_id').notNull(),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    uniqueMarker: unique('slack_proactive_markers_unique').on(
      table.organizationId,
      table.proactiveType,
      table.contextId,
      table.recipientId,
    ),
    expiresIdx: index('slack_proactive_markers_expires_idx').on(table.expiresAt),
  }),
);

// Sent recap linkage for no-response follow-up generation.
export const slackProactiveFollowups = pgTable(
  'slack_proactive_followups',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    originSuggestionId: text('origin_suggestion_id').notNull(),
    originMessageId: text('origin_message_id').notNull(),
    originChannelId: text('origin_channel_id').notNull(),
    originMessageTs: text('origin_message_ts').notNull(),
    recipientId: text('recipient_id').notNull(),
    recipientType: text('recipient_type').notNull(),
    hasReply: boolean('has_reply').notNull().default(false),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull().defaultNow(),
    followUpGeneratedAt: timestamp('follow_up_generated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    uniqueOrigin: unique('slack_proactive_followups_origin_unique').on(
      table.organizationId,
      table.originMessageId,
    ),
    replyIdx: index('slack_proactive_followups_reply_idx').on(
      table.organizationId,
      table.hasReply,
      table.lastCheckedAt,
    ),
  }),
);

// Dead letter table for failed suggestion processing
export const suggestionFailures = pgTable(
  'suggestion_failures',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    eventName: text('event_name').notNull(),
    eventData: jsonb('event_data').notNull(),
    errorMessage: text('error_message').notNull(),
    errorStack: text('error_stack'),
    retryCount: real('retry_count').notNull().default(0),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    eventNameIdx: index('suggestion_failures_event_name_idx').on(table.eventName),
    resolvedIdx: index('suggestion_failures_resolved_idx').on(table.resolvedAt),
  }),
);
