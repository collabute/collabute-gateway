import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const mcpOauthGrants = pgTable(
  'mcp_oauth_grants',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    clientId: text('client_id').notNull(),
    clientName: text('client_name'),
    scopes: text('scopes').array().notNull().default([]),
    grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    clientIdx: index('mcp_oauth_grants_client_idx').on(table.clientId),
    orgUserClientIdx: index('mcp_oauth_grants_org_user_client_idx').on(
      table.organizationId,
      table.userId,
      table.clientId,
    ),
    revokedIdx: index('mcp_oauth_grants_revoked_idx').on(table.revokedAt),
  }),
);

export const mcpOauthAuthCodes = pgTable(
  'mcp_oauth_auth_codes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    codeHash: text('code_hash').notNull(),
    clientId: text('client_id').notNull(),
    clientName: text('client_name'),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    grantId: text('grant_id')
      .notNull()
      .references(() => mcpOauthGrants.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    codeHashUidx: uniqueIndex('mcp_oauth_auth_codes_hash_uidx').on(table.codeHash),
    expiresIdx: index('mcp_oauth_auth_codes_expires_idx').on(table.expiresAt),
    consumedIdx: index('mcp_oauth_auth_codes_consumed_idx').on(table.consumedAt),
    grantIdx: index('mcp_oauth_auth_codes_grant_idx').on(table.grantId),
  }),
);

export const mcpOauthAccessTokens = pgTable(
  'mcp_oauth_access_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull(),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    grantId: text('grant_id')
      .notNull()
      .references(() => mcpOauthGrants.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    tokenHashUidx: uniqueIndex('mcp_oauth_access_tokens_hash_uidx').on(table.tokenHash),
    organizationIdx: index('mcp_oauth_access_tokens_org_idx').on(table.organizationId),
    userIdx: index('mcp_oauth_access_tokens_user_idx').on(table.userId),
    expiresIdx: index('mcp_oauth_access_tokens_expires_idx').on(table.expiresAt),
    revokedIdx: index('mcp_oauth_access_tokens_revoked_idx').on(table.revokedAt),
    grantIdx: index('mcp_oauth_access_tokens_grant_idx').on(table.grantId),
  }),
);

export const mcpOauthDeviceCodes = pgTable(
  'mcp_oauth_device_codes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    deviceCodeHash: text('device_code_hash').notNull(),
    userCode: text('user_code').notNull(),
    clientId: text('client_id').notNull().default('mcp-device-client'),
    clientName: text('client_name'),
    requestedScopes: text('requested_scopes').array().notNull().default([]),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    grantId: text('grant_id').references(() => mcpOauthGrants.id, { onDelete: 'set null' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    deviceCodeHashUidx: uniqueIndex('mcp_oauth_device_codes_hash_uidx').on(table.deviceCodeHash),
    userCodeUidx: uniqueIndex('mcp_oauth_device_codes_user_code_uidx').on(table.userCode),
    clientIdx: index('mcp_oauth_device_codes_client_idx').on(table.clientId),
    statusIdx: index('mcp_oauth_device_codes_status_idx').on(table.status),
    expiresIdx: index('mcp_oauth_device_codes_expires_idx').on(table.expiresAt),
    grantIdx: index('mcp_oauth_device_codes_grant_idx').on(table.grantId),
  }),
);

export const mcpOauthRefreshTokens = pgTable(
  'mcp_oauth_refresh_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull(),
    clientId: text('client_id').notNull().default('mcp-client'),
    clientName: text('client_name'),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    grantId: text('grant_id').references(() => mcpOauthGrants.id, { onDelete: 'set null' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    tokenHashUidx: uniqueIndex('mcp_oauth_refresh_tokens_hash_uidx').on(table.tokenHash),
    clientIdx: index('mcp_oauth_refresh_tokens_client_idx').on(table.clientId),
    organizationIdx: index('mcp_oauth_refresh_tokens_org_idx').on(table.organizationId),
    userIdx: index('mcp_oauth_refresh_tokens_user_idx').on(table.userId),
    expiresIdx: index('mcp_oauth_refresh_tokens_expires_idx').on(table.expiresAt),
    revokedIdx: index('mcp_oauth_refresh_tokens_revoked_idx').on(table.revokedAt),
    grantIdx: index('mcp_oauth_refresh_tokens_grant_idx').on(table.grantId),
  }),
);

export const mcpOauthGrantsRelations = relations(mcpOauthGrants, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthGrants.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthGrants.userId],
    references: [user.id],
  }),
}));

export const mcpOauthAuthCodesRelations = relations(mcpOauthAuthCodes, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthAuthCodes.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthAuthCodes.userId],
    references: [user.id],
  }),
  grant: one(mcpOauthGrants, {
    fields: [mcpOauthAuthCodes.grantId],
    references: [mcpOauthGrants.id],
  }),
}));

export const mcpOauthAccessTokensRelations = relations(mcpOauthAccessTokens, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthAccessTokens.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthAccessTokens.userId],
    references: [user.id],
  }),
  grant: one(mcpOauthGrants, {
    fields: [mcpOauthAccessTokens.grantId],
    references: [mcpOauthGrants.id],
  }),
}));

export const mcpOauthDeviceCodesRelations = relations(mcpOauthDeviceCodes, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthDeviceCodes.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthDeviceCodes.userId],
    references: [user.id],
  }),
  grant: one(mcpOauthGrants, {
    fields: [mcpOauthDeviceCodes.grantId],
    references: [mcpOauthGrants.id],
  }),
}));

export const mcpOauthRefreshTokensRelations = relations(mcpOauthRefreshTokens, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthRefreshTokens.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthRefreshTokens.userId],
    references: [user.id],
  }),
  grant: one(mcpOauthGrants, {
    fields: [mcpOauthRefreshTokens.grantId],
    references: [mcpOauthGrants.id],
  }),
}));

export type McpOauthGrant = InferSelectModel<typeof mcpOauthGrants>;
export type McpOauthAuthCode = InferSelectModel<typeof mcpOauthAuthCodes>;
export type McpOauthAccessToken = InferSelectModel<typeof mcpOauthAccessTokens>;
export type McpOauthDeviceCode = InferSelectModel<typeof mcpOauthDeviceCodes>;
export type McpOauthRefreshToken = InferSelectModel<typeof mcpOauthRefreshTokens>;
