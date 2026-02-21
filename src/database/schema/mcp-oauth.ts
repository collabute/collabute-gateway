import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const mcpOauthDeviceCodes = pgTable(
  'mcp_oauth_device_codes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    deviceCodeHash: text('device_code_hash').notNull(),
    userCode: text('user_code').notNull(),
    clientName: text('client_name'),
    requestedScopes: text('requested_scopes').array().notNull().default([]),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    organizationId: text('organization_id').references(() => organization.id, { onDelete: 'set null' }),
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
    statusIdx: index('mcp_oauth_device_codes_status_idx').on(table.status),
    expiresIdx: index('mcp_oauth_device_codes_expires_idx').on(table.expiresAt),
  }),
);

export const mcpOauthRefreshTokens = pgTable(
  'mcp_oauth_refresh_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull(),
    clientName: text('client_name'),
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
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
    tokenHashUidx: uniqueIndex('mcp_oauth_refresh_tokens_hash_uidx').on(table.tokenHash),
    organizationIdx: index('mcp_oauth_refresh_tokens_org_idx').on(table.organizationId),
    userIdx: index('mcp_oauth_refresh_tokens_user_idx').on(table.userId),
    expiresIdx: index('mcp_oauth_refresh_tokens_expires_idx').on(table.expiresAt),
    revokedIdx: index('mcp_oauth_refresh_tokens_revoked_idx').on(table.revokedAt),
  }),
);

export const mcpOauthDeviceCodesRelations = relations(mcpOauthDeviceCodes, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpOauthDeviceCodes.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpOauthDeviceCodes.userId],
    references: [user.id],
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
}));

export type McpOauthDeviceCode = InferSelectModel<typeof mcpOauthDeviceCodes>;
export type McpOauthRefreshToken = InferSelectModel<typeof mcpOauthRefreshTokens>;
