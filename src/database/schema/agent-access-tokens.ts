import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const agentAccessTokens = pgTable(
  'agent_access_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenPrefix: text('token_prefix').notNull(),
    tokenHash: text('token_hash').notNull(),
    name: text('name').notNull(),
    scopes: text('scopes').array().notNull().default([]),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => ({
    tokenPrefixUidx: uniqueIndex('agent_access_tokens_token_prefix_uidx').on(table.tokenPrefix),
    organizationIdx: index('agent_access_tokens_org_idx').on(table.organizationId),
    userIdx: index('agent_access_tokens_user_idx').on(table.userId),
    expiresIdx: index('agent_access_tokens_expires_idx').on(table.expiresAt),
    revokedIdx: index('agent_access_tokens_revoked_idx').on(table.revokedAt),
  }),
);

export const agentAccessTokensRelations = relations(agentAccessTokens, ({ one }) => ({
  organization: one(organization, {
    fields: [agentAccessTokens.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [agentAccessTokens.userId],
    references: [user.id],
  }),
}));

export type AgentAccessToken = InferSelectModel<typeof agentAccessTokens>;
