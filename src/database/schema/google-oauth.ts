import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { user } from './auth';

/**
 * Google OAuth tokens for calendar integration
 * Stores access and refresh tokens for Google Calendar API
 */
export const googleOAuthTokens = pgTable(
  'google_oauth_tokens',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // User this token belongs to (WorkOS user ID, not FK since users are external)
    userId: text('user_id').notNull().unique(),

    // OAuth tokens
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token').notNull(),

    // Token expiration
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),

    // Granted scopes (comma-separated)
    scopes: text('scopes').notNull(),

    // OAuth client that issued the refresh token. Existing desktop tokens use
    // the default, while hosted browser and mobile callbacks use the web client.
    clientKind: text('client_kind').notNull().default('desktop'),

    // Google account email (for display purposes)
    email: text('email'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userIdIdx: index('google_oauth_tokens_user_id_idx').on(table.userId),
  }),
);

export const googleOAuthTokensRelations = relations(googleOAuthTokens, ({ one }) => ({
  user: one(user, {
    fields: [googleOAuthTokens.userId],
    references: [user.id],
  }),
}));

export type GoogleOAuthToken = InferSelectModel<typeof googleOAuthTokens>;
