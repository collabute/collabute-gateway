import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { createId } from './utils';

/**
 * Gmail is intentionally stored independently from Calendar credentials. A
 * Gmail reconnect must never overwrite a Calendar refresh token (or vice versa).
 */
export const gmailOAuthTokens = pgTable(
  'gmail_oauth_tokens',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id').notNull().unique(),
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted').notNull(),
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
    userIdIdx: index('gmail_oauth_tokens_user_id_idx').on(table.userId),
  }),
);

export const gmailOAuthTokensRelations = relations(gmailOAuthTokens, ({ one }) => ({
  user: one(user, {
    fields: [gmailOAuthTokens.userId],
    references: [user.id],
  }),
}));

export type GmailOAuthToken = InferSelectModel<typeof gmailOAuthTokens>;
