import { pgTable, text, timestamp, index, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { users } from './auth';

export const googleIdentities = pgTable(
  'google_identities',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    googleEmail: text('google_email').notNull(),
    googleUserId: text('google_user_id'),
    refreshToken: text('refresh_token'), // Encrypted AES-256-GCM

    // OAuth scope tracking
    grantedScopes: text('granted_scopes').array(),
    accessTokenExpiresAt: timestamp('access_token_expires_at', {
      withTimezone: true,
    }),

    // Connection status
    isConnected: boolean('is_connected').notNull().default(true),
    lastRefreshedAt: timestamp('last_refreshed_at', { withTimezone: true }),
    tokenError: text('token_error'),

    // Token source: 'workos' = from Google SSO login, 'direct' = from separate OAuth flow
    tokenSource: text('token_source').$type<'workos' | 'direct'>().default('direct'),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    userId: text('user_id').notNull().unique(),
  },
  (table) => ({
    emailIdx: index('google_identities_email_idx').on(table.googleEmail),
    googleUserIdIdx: index('google_identities_google_user_id_idx').on(table.googleUserId),
  }),
);

export const googleIdentitiesRelations = relations(googleIdentities, ({ one }) => ({
  user: one(users, {
    fields: [googleIdentities.userId],
    references: [users.id],
  }),
}));
