import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const mcpAuditLogs = pgTable(
  'mcp_audit_logs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    requestId: text('request_id').notNull(),
    method: text('method').notNull(),
    toolName: text('tool_name'),
    clientId: text('client_id'),
    scopeSet: text('scope_set').array().notNull().default([]),
    authFlow: text('auth_flow'),
    redactedArgsSummary: jsonb('redacted_args_summary').$type<Record<string, unknown>>(),
    status: text('status').notNull(), // success | error
    errorCode: text('error_code'),
    latencyMs: integer('latency_ms').notNull(),
    resultSizeBytes: integer('result_size_bytes'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => ({
    orgCreatedIdx: index('mcp_audit_logs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    userCreatedIdx: index('mcp_audit_logs_user_created_idx').on(table.userId, table.createdAt),
    methodIdx: index('mcp_audit_logs_method_idx').on(table.method),
    clientIdx: index('mcp_audit_logs_client_idx').on(table.clientId),
    requestIdx: index('mcp_audit_logs_request_id_idx').on(table.requestId),
  }),
);

export const mcpAuditLogsRelations = relations(mcpAuditLogs, ({ one }) => ({
  organization: one(organization, {
    fields: [mcpAuditLogs.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [mcpAuditLogs.userId],
    references: [user.id],
  }),
}));

export type McpAuditLog = InferSelectModel<typeof mcpAuditLogs>;
