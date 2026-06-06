import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

/**
 * Microsoft OAuth tokens for Outlook calendar integration.
 */
export const microsoftOAuthTokens = pgTable(
  'microsoft_oauth_tokens',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    userId: text('user_id').notNull().unique(),

    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    scopes: text('scopes').notNull(),

    email: text('email'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userIdIdx: index('microsoft_oauth_tokens_user_id_idx').on(table.userId),
  }),
);

export const microsoftOAuthTokensRelations = relations(microsoftOAuthTokens, ({ one }) => ({
  user: one(user, {
    fields: [microsoftOAuthTokens.userId],
    references: [user.id],
  }),
}));

export type MicrosoftOAuthToken = InferSelectModel<typeof microsoftOAuthTokens>;

/**
 * Short-lived OAuth transaction state for Microsoft calendar connections.
 */
export const microsoftOAuthStates = pgTable(
  'microsoft_oauth_states',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    stateHash: text('state_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    codeVerifierEncrypted: text('code_verifier_encrypted').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    returnTo: text('return_to').notNull(),
    returnUri: text('return_uri').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    stateHashIdx: index('microsoft_oauth_states_state_hash_idx').on(table.stateHash),
    userCreatedIdx: index('microsoft_oauth_states_user_created_idx').on(
      table.userId,
      table.createdAt,
    ),
  }),
);

export const microsoftOAuthStatesRelations = relations(microsoftOAuthStates, ({ one }) => ({
  user: one(user, {
    fields: [microsoftOAuthStates.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [microsoftOAuthStates.organizationId],
    references: [organization.id],
  }),
}));

export type MicrosoftOAuthState = InferSelectModel<typeof microsoftOAuthStates>;
