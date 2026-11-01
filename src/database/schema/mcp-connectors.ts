import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { createId } from './utils';

/**
 * OAuth clients Collabute registered with a remote MCP authorization server
 * through dynamic client registration (RFC 7591). One registration serves
 * every user, so it is stored once per provider/issuer/redirect URI and reused
 * instead of registering again on each connect. The full registration
 * response (client secret, registration access token) is encrypted.
 */
export const remoteMcpClientRegistrations = pgTable(
  'remote_mcp_client_registrations',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    provider: text('provider').notNull(),
    issuer: text('issuer').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    clientId: text('client_id').notNull(),
    registrationEncrypted: text('registration_encrypted').notNull(),
    clientSecretExpiresAt: timestamp('client_secret_expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    providerIssuerRedirectUidx: uniqueIndex('remote_mcp_client_registrations_provider_uidx').on(
      table.provider,
      table.issuer,
      table.redirectUri,
    ),
  }),
);

export type RemoteMcpClientRegistration = InferSelectModel<typeof remoteMcpClientRegistrations>;

/**
 * Per-user connections to a vendor's remote MCP server (Linear, Atlassian, ...).
 * Tokens and the OAuth client registration are encrypted with
 * TokenEncryptionService. `oauthMetadata` holds the non-secret endpoints
 * discovered at connect time so refresh and revoke need no rediscovery.
 */
export const userMcpConnections = pgTable(
  'user_mcp_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    serverUrl: text('server_url').notNull(),
    clientRegistrationEncrypted: text('client_registration_encrypted').notNull(),
    oauthMetadata: jsonb('oauth_metadata')
      .$type<{
        issuer: string;
        resource?: string;
        tokenEndpoint: string;
        revocationEndpoint?: string | null;
      }>()
      .notNull(),
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted'),
    tokenType: text('token_type').notNull().default('Bearer'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    scopes: text('scopes').array().notNull().default([]),
    accountLabel: text('account_label'),
    // connected | error (refresh failed; the user must reconnect)
    status: text('status').notNull().default('connected'),
    lastError: text('last_error'),
    /**
     * Changes on every write to the tokens or status. Refresh and
     * mark-reconnect update only `WHERE revision = <the one they read>`, so an
     * older grant can never overwrite a newer one.
     */
    revision: text('revision').notNull().$defaultFn(createId),
    /**
     * Refresh lease. The instance refreshing this grant sets it to now() + 20s
     * and clears it when it writes the result; others wait for the rotated
     * token instead of refreshing. No transaction is held over the token call.
     */
    refreshLockUntil: timestamp('refresh_lock_until', { withTimezone: true }),
    connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userProviderUidx: uniqueIndex('user_mcp_connections_user_provider_uidx').on(
      table.userId,
      table.provider,
    ),
  }),
);

export const userMcpConnectionsRelations = relations(userMcpConnections, ({ one }) => ({
  user: one(user, {
    fields: [userMcpConnections.userId],
    references: [user.id],
  }),
}));

export type UserMcpConnection = InferSelectModel<typeof userMcpConnections>;

/**
 * A finished OAuth grant waiting to be claimed. The public callback cannot
 * tell who is in the browser, so it parks the tokens here under a one-time
 * claim code and only the user who started the connect (`userId`, from the
 * OAuth state) can move them into user_mcp_connections. Rows never serve tool
 * calls and expire after a few minutes.
 */
export const userMcpPendingConnections = pgTable(
  'user_mcp_pending_connections',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    claimCodeHash: text('claim_code_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    serverUrl: text('server_url').notNull(),
    clientRegistrationEncrypted: text('client_registration_encrypted').notNull(),
    oauthMetadata: jsonb('oauth_metadata')
      .$type<{
        issuer: string;
        resource?: string;
        tokenEndpoint: string;
        revocationEndpoint?: string | null;
      }>()
      .notNull(),
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted'),
    tokenType: text('token_type').notNull().default('Bearer'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    scopes: text('scopes').array().notNull().default([]),
    accountLabel: text('account_label'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userExpiresIdx: index('user_mcp_pending_connections_user_expires_idx').on(
      table.userId,
      table.expiresAt,
    ),
    // For the all-users sweep (McpConnectorsMaintenanceService).
    expiresIdx: index('user_mcp_pending_connections_expires_idx').on(table.expiresAt),
  }),
);

export type UserMcpPendingConnection = InferSelectModel<typeof userMcpPendingConnections>;

/** Short-lived OAuth transaction state (state hash + PKCE verifier) for remote MCP connects. */
export const userMcpOAuthStates = pgTable(
  'user_mcp_oauth_states',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    stateHash: text('state_hash').notNull().unique(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    clientRegistrationEncrypted: text('client_registration_encrypted').notNull(),
    codeVerifierEncrypted: text('code_verifier_encrypted').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    resource: text('resource').notNull(),
    oauthMetadata: jsonb('oauth_metadata')
      .$type<{
        issuer: string;
        resource?: string;
        tokenEndpoint: string;
        revocationEndpoint?: string | null;
      }>()
      .notNull(),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userCreatedIdx: index('user_mcp_oauth_states_user_created_idx').on(
      table.userId,
      table.createdAt,
    ),
    // For the all-users sweep (McpConnectorsMaintenanceService).
    expiresIdx: index('user_mcp_oauth_states_expires_idx').on(table.expiresAt),
  }),
);

export type UserMcpOAuthState = InferSelectModel<typeof userMcpOAuthStates>;
