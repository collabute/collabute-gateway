import { type InferInsertModel, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, real, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { createId } from './utils';

/**
 * Memory kinds Flow keeps today. Stored as text, not a Postgres enum, so a new
 * kind needs no migration: add it here and to the validation that writes it.
 */
export const USER_MEMORY_TYPES = ['fact', 'preference', 'decision', 'context'] as const;
export type UserMemoryType = (typeof USER_MEMORY_TYPES)[number];

export const USER_MEMORY_SOURCES = ['conversation', 'meeting', 'user_explicit'] as const;
export type UserMemorySource = (typeof USER_MEMORY_SOURCES)[number];

/**
 * Per-user memories Flow keeps between conversations, one short markdown note
 * each. `name` is a kebab-case slug, unique per user, that agents use to read,
 * rewrite or delete a memory; `description` is the one line shown in the
 * memory index every turn. Replaces the AgentMemory nodes in Memgraph;
 * `legacy_memgraph_id` keys the one-off copy so it can be re-run safely.
 */
export const userMemories = pgTable(
  'user_memories',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id'),
    name: text('name').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    type: text('type').notNull(),
    body: text('body').notNull(),
    source: text('source').notNull(),
    confidence: real('confidence').notNull().default(1),
    // sha256 of the normalized body: near-identical memories share it.
    contentFingerprint: text('content_fingerprint').notNull(),
    // The chat a memory was extracted from, so deleting that chat forgets it.
    conversationId: text('conversation_id'),
    legacyMemgraphId: text('legacy_memgraph_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastReferencedAt: timestamp('last_referenced_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userNameUidx: uniqueIndex('user_memories_user_name_uidx').on(table.userId, table.name),
    legacyMemgraphIdUidx: uniqueIndex('user_memories_legacy_memgraph_id_uidx').on(
      table.legacyMemgraphId,
    ),
    userUpdatedIdx: index('user_memories_user_updated_idx').on(table.userId, table.updatedAt),
    userTypeIdx: index('user_memories_user_type_idx').on(table.userId, table.type),
    userFingerprintIdx: index('user_memories_user_fingerprint_idx').on(
      table.userId,
      table.contentFingerprint,
    ),
    userConversationIdx: index('user_memories_user_conversation_idx').on(
      table.userId,
      table.conversationId,
    ),
  }),
);

export type UserMemory = InferSelectModel<typeof userMemories>;
export type NewUserMemory = InferInsertModel<typeof userMemories>;
