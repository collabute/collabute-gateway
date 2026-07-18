import { relations, type InferInsertModel, type InferSelectModel } from 'drizzle-orm';
import {
  boolean,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { meetings } from './meetings';
import { createId } from './utils';

export const imessageAgentConnectionStatusEnum = pgEnum('imessage_agent_connection_status', [
  'connected',
  'pending',
  'disabled',
]);

export const imessageAgentToneEnum = pgEnum('imessage_agent_tone', [
  'funny',
  'balanced',
  'concise',
]);

export const imessageAgentMessageDirectionEnum = pgEnum('imessage_agent_message_direction', [
  'inbound',
  'outbound',
]);

export const imessageAgentMessageStatusEnum = pgEnum('imessage_agent_message_status', [
  'received',
  'queued',
  'sent',
  'failed',
  'skipped',
]);

export type ImessageAgentConnectionStatus =
  (typeof imessageAgentConnectionStatusEnum.enumValues)[number];
export type ImessageAgentTone = (typeof imessageAgentToneEnum.enumValues)[number];
export type ImessageAgentMessageDirection =
  (typeof imessageAgentMessageDirectionEnum.enumValues)[number];
export type ImessageAgentMessageStatus = (typeof imessageAgentMessageStatusEnum.enumValues)[number];

export const imessageAgentConnections = pgTable(
  'imessage_agent_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    phoneNumberEncrypted: text('phone_number_encrypted'),
    phoneNumberHash: text('phone_number_hash'),
    phoneLast4: text('phone_last4'),

    photonSpaceId: text('photon_space_id'),

    verificationCodeHash: text('verification_code_hash'),
    verificationExpiresAt: timestamp('verification_expires_at', { withTimezone: true }),

    status: imessageAgentConnectionStatusEnum('status').notNull().default('pending'),
    enabled: boolean('enabled').notNull().default(false),

    optedInAt: timestamp('opted_in_at', { withTimezone: true }),
    optedOutAt: timestamp('opted_out_at', { withTimezone: true }),
    lastInboundAt: timestamp('last_inbound_at', { withTimezone: true }),
    lastOutboundAt: timestamp('last_outbound_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    organizationUserUnique: unique('imessage_agent_connections_org_user_unique').on(
      table.organizationId,
      table.userId,
    ),
    photonSpaceIdUnique: unique('imessage_agent_connections_photon_space_id_unique').on(
      table.photonSpaceId,
    ),
    organizationUserStatusIdx: index('imessage_agent_connections_org_user_status_idx').on(
      table.organizationId,
      table.userId,
      table.status,
    ),
    organizationEnabledIdx: index('imessage_agent_connections_org_enabled_idx').on(
      table.organizationId,
      table.enabled,
    ),
    phoneNumberHashIdx: index('imessage_agent_connections_phone_hash_idx').on(
      table.phoneNumberHash,
    ),
    verificationExpiresAtIdx: index('imessage_agent_connections_verification_expires_idx').on(
      table.verificationExpiresAt,
    ),
  }),
);

export const imessageAgentSettings = pgTable(
  'imessage_agent_settings',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    meetingPrepEnabled: boolean('meeting_prep_enabled').notNull().default(true),
    followUpsEnabled: boolean('follow_ups_enabled').notNull().default(true),
    postMeetingAnnouncementsEnabled: boolean('post_meeting_announcements_enabled')
      .notNull()
      .default(true),
    quietHoursEnabled: boolean('quiet_hours_enabled').notNull().default(false),
    quietHoursStart: text('quiet_hours_start'),
    quietHoursEnd: text('quiet_hours_end'),
    timezone: text('timezone').notNull().default('UTC'),
    tone: imessageAgentToneEnum('tone').notNull().default('funny'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    organizationUserUnique: unique('imessage_agent_settings_org_user_unique').on(
      table.organizationId,
      table.userId,
    ),
    organizationUserIdx: index('imessage_agent_settings_org_user_idx').on(
      table.organizationId,
      table.userId,
    ),
  }),
);

export const imessageAgentMessages = pgTable(
  'imessage_agent_messages',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    connectionId: text('connection_id').references(() => imessageAgentConnections.id, {
      onDelete: 'set null',
    }),

    photonMessageId: text('photon_message_id'),
    photonSpaceId: text('photon_space_id'),

    direction: imessageAgentMessageDirectionEnum('direction').notNull(),
    bodyPreview: text('body_preview'),
    status: imessageAgentMessageStatusEnum('status').notNull(),

    linkedMeetingId: text('linked_meeting_id').references(() => meetings.id, {
      onDelete: 'set null',
    }),
    backendConversationId: text('backend_conversation_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    photonMessageUnique: unique('imessage_agent_messages_photon_message_unique').on(
      table.photonSpaceId,
      table.photonMessageId,
    ),
    organizationCreatedIdx: index('imessage_agent_messages_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    connectionCreatedIdx: index('imessage_agent_messages_connection_created_idx').on(
      table.connectionId,
      table.createdAt,
    ),
    userCreatedIdx: index('imessage_agent_messages_user_created_idx').on(
      table.userId,
      table.createdAt,
    ),
    photonSpaceIdx: index('imessage_agent_messages_photon_space_idx').on(table.photonSpaceId),
    linkedMeetingIdx: index('imessage_agent_messages_linked_meeting_idx').on(table.linkedMeetingId),
    backendConversationIdx: index('imessage_agent_messages_backend_conversation_idx').on(
      table.backendConversationId,
    ),
  }),
);

export const imessageAgentConnectionsRelations = relations(
  imessageAgentConnections,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [imessageAgentConnections.organizationId],
      references: [organizations.id],
    }),
    user: one(users, {
      fields: [imessageAgentConnections.userId],
      references: [users.id],
    }),
    messages: many(imessageAgentMessages),
  }),
);

export const imessageAgentSettingsRelations = relations(imessageAgentSettings, ({ one }) => ({
  organization: one(organizations, {
    fields: [imessageAgentSettings.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [imessageAgentSettings.userId],
    references: [users.id],
  }),
}));

export const imessageAgentMessagesRelations = relations(imessageAgentMessages, ({ one }) => ({
  organization: one(organizations, {
    fields: [imessageAgentMessages.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [imessageAgentMessages.userId],
    references: [users.id],
  }),
  connection: one(imessageAgentConnections, {
    fields: [imessageAgentMessages.connectionId],
    references: [imessageAgentConnections.id],
  }),
  linkedMeeting: one(meetings, {
    fields: [imessageAgentMessages.linkedMeetingId],
    references: [meetings.id],
  }),
}));

export type ImessageAgentConnection = InferSelectModel<typeof imessageAgentConnections>;
export type NewImessageAgentConnection = InferInsertModel<typeof imessageAgentConnections>;
export type ImessageAgentSettings = InferSelectModel<typeof imessageAgentSettings>;
export type NewImessageAgentSettings = InferInsertModel<typeof imessageAgentSettings>;
export type ImessageAgentMessage = InferSelectModel<typeof imessageAgentMessages>;
export type NewImessageAgentMessage = InferInsertModel<typeof imessageAgentMessages>;
