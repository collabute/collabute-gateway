import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { user } from './auth';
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
