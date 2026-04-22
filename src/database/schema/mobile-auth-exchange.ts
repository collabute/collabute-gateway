import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { createId } from './utils';

/**
 * Ephemeral one-time codes that gate the PKCE-protected mobile OAuth flow.
 *
 * Flow:
 *   1. Mobile generates `code_verifier` + `code_challenge = S256(code_verifier)`.
 *   2. Mobile hits /api/auth/mobile/login with the challenge; backend completes
 *      WorkOS token exchange, then stores the resulting tokens here keyed by a
 *      freshly-minted `exchange_code`.
 *   3. Backend redirects to `collabute-mobile://auth/callback?exchange_code=...`.
 *   4. Mobile POSTs {exchange_code, code_verifier} to /api/auth/mobile/exchange
 *      over TLS body. Backend verifies SHA256(verifier) == challenge, consumes
 *      the row, returns tokens in the response body.
 *
 * The `exchange_code` itself is hashed on write so a DB leak does not hand out
 * tokens; the plaintext only lives in the one redirect + one POST.
 */
export const mobileAuthExchangeCodes = pgTable(
  'mobile_auth_exchange_codes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    codeHash: text('code_hash').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token'),
    userPayload: text('user_payload').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    codeHashIdx: index('mobile_auth_exchange_codes_hash_idx').on(table.codeHash),
    expiresIdx: index('mobile_auth_exchange_codes_expires_idx').on(table.expiresAt),
  }),
);

export const mobileAuthExchangeCodesRelations = relations(mobileAuthExchangeCodes, ({ one }) => ({
  user: one(user, {
    fields: [mobileAuthExchangeCodes.userId],
    references: [user.id],
  }),
}));

export type MobileAuthExchangeCode = InferSelectModel<typeof mobileAuthExchangeCodes>;
