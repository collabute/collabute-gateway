import { relations, type InferSelectModel } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { organization } from './auth';
import { createId } from './utils';

export const CODING_AGENT_PROVIDERS = ['cursor', 'tembo', 'devin'] as const;
export type CodingAgentProvider = (typeof CODING_AGENT_PROVIDERS)[number];

/**
 * Org-scoped Cursor / Tembo / Devin API key connections.
 * `encryptedApiKey` holds ciphertext; TokenEncryptionService is applied by callers.
 */
export const codingAgentConnections = pgTable(
  'coding_agent_connections',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<CodingAgentProvider>().notNull(),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    displayName: text('display_name'),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    lastError: text('last_error'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('coding_agent_connections_org_provider_idx').on(table.organizationId, table.provider),
    index('coding_agent_connections_org_default_idx').on(table.organizationId, table.isDefault),
  ],
);

export const codingAgentConnectionsRelations = relations(codingAgentConnections, ({ one }) => ({
  organization: one(organization, {
    fields: [codingAgentConnections.organizationId],
    references: [organization.id],
  }),
}));

export type CodingAgentConnection = InferSelectModel<typeof codingAgentConnections>;
