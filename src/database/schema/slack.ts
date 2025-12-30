import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

export const slackWorkspaces = pgTable(
  'slack_workspaces',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    teamId: text('team_id').notNull().unique(),
    teamName: text('team_name').notNull(),
    accessToken: text('access_token').notNull(),

    botUserId: text('bot_user_id').notNull(),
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
    teamIdIdx: index('slack_workspaces_team_id_idx').on(table.teamId),
  }),
);

export const slackWorkspacesRelations = relations(
  slackWorkspaces,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [slackWorkspaces.organizationId],
      references: [organizations.id],
    }),
    identities: many(slackIdentities),
    channels: many(slackChannels),
  }),
);

export const slackIdentities = pgTable(
  'slack_identities',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    slackUserId: text('slack_user_id').notNull(),
    slackUsername: text('slack_username'),
    slackEmail: text('slack_email'),
    slackDisplayName: text('slack_display_name'),
    slackAvatar: text('slack_avatar'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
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

export const slackIdentitiesRelations = relations(
  slackIdentities,
  ({ one }) => ({
    user: one(users, {
      fields: [slackIdentities.userId],
      references: [users.id],
    }),
    workspace: one(slackWorkspaces, {
      fields: [slackIdentities.workspaceId],
      references: [slackWorkspaces.id],
    }),
  }),
);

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
