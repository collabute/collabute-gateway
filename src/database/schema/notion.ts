import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

/**
 * Notion workspace connections. Per-user: each user authorizes their own
 * Notion account and the AI agent sees only pages that user shared with the
 * integration. Notion access tokens do not expire, so there is no refresh
 * token or expiry column.
 */
export const notionConnections = pgTable(
  'notion_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    userId: text('user_id').notNull().unique(),

    accessToken: text('access_token').notNull(),
    botId: text('bot_id'),
    workspaceId: text('workspace_id'),
    workspaceName: text('workspace_name'),
    workspaceIcon: text('workspace_icon'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userIdIdx: index('notion_connections_user_id_idx').on(table.userId),
  }),
);

export const notionConnectionsRelations = relations(notionConnections, ({ one }) => ({
  user: one(user, {
    fields: [notionConnections.userId],
    references: [user.id],
  }),
}));

export type NotionConnection = InferSelectModel<typeof notionConnections>;

/**
 * Short-lived OAuth transaction state for Notion connections.
 * Notion OAuth does not support PKCE, so no code verifier is stored.
 */
export const notionOAuthStates = pgTable(
  'notion_oauth_states',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    stateHash: text('state_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    redirectUri: text('redirect_uri').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    stateHashIdx: index('notion_oauth_states_state_hash_idx').on(table.stateHash),
    userCreatedIdx: index('notion_oauth_states_user_created_idx').on(
      table.userId,
      table.createdAt,
    ),
  }),
);

export const notionOAuthStatesRelations = relations(notionOAuthStates, ({ one }) => ({
  user: one(user, {
    fields: [notionOAuthStates.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [notionOAuthStates.organizationId],
    references: [organization.id],
  }),
}));

export type NotionOAuthState = InferSelectModel<typeof notionOAuthStates>;
