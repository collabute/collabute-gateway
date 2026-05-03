import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const posthogMcpOAuthStates = pgTable(
  'posthog_mcp_oauth_states',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    stateHash: text('state_hash').notNull().unique(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    clientSecretEncrypted: text('client_secret_encrypted'),
    codeVerifierEncrypted: text('code_verifier_encrypted').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    scopes: jsonb('scopes').$type<string[]>().default([]).notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    stateHashIdx: index('posthog_mcp_oauth_states_state_hash_idx').on(table.stateHash),
    orgCreatedIdx: index('posthog_mcp_oauth_states_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  }),
);

export const posthogMcpOAuthStatesRelations = relations(posthogMcpOAuthStates, ({ one }) => ({
  organization: one(organization, {
    fields: [posthogMcpOAuthStates.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [posthogMcpOAuthStates.userId],
    references: [user.id],
  }),
}));

export type PosthogMcpOAuthState = InferSelectModel<typeof posthogMcpOAuthStates>;
