import { type InferSelectModel } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { createId } from './utils';

/** pgvector column for 1536-dimension embeddings (EmbeddingService). */
const vector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(1536)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    return JSON.parse(value);
  },
});

/**
 * Org memory that used to live as nodes in Memgraph. Meetings, tasks, topics
 * and participants are read from their own tables; these hold what had no
 * other home. Rows from before 2026-11-12 were copied once from Memgraph
 * (collabute-gateway#257), which has since been deleted.
 */

/** Decisions from `decision.extracted` events (Slack and meetings). */
export const contextDecisions = pgTable(
  'context_decisions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    decisionType: text('decision_type').notNull().default('unknown'),
    confidence: real('confidence').notNull().default(0.5),
    status: text('status').notNull().default('ACTIVE'),
    // 'long' when confidence >= 0.6, as the graph tiered it; reads use long only.
    memoryTier: text('memory_tier').notNull().default('long'),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id'),
    sourceQuote: text('source_quote'),
    sourceSegmentId: text('source_segment_id'),
    sourceStartTime: real('source_start_time'),
    sourceEndTime: real('source_end_time'),
    madeByUserId: text('made_by_user_id'),
    agreedByUserIds: jsonb('agreed_by_user_ids').$type<string[]>().notNull().default([]),
    topicIds: jsonb('topic_ids').$type<string[]>().notNull().default([]),
    embedding: vector('embedding'),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgMadeAtIdx: index('context_decisions_org_made_at_idx').on(table.organizationId, table.madeAt),
    orgSourceIdx: index('context_decisions_org_source_idx').on(
      table.organizationId,
      table.sourceId,
    ),
  }),
);

/** Blockers from `blocker.signal` events (task-service). */
export const contextBlockerSignals = pgTable(
  'context_blocker_signals',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    severity: text('severity').notNull().default('medium'),
    status: text('status').notNull().default('ACTIVE'),
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    detectedBy: text('detected_by'),
    evidenceSnippet: text('evidence_snippet'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgStatusIdx: index('context_blocker_signals_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
  }),
);

/** Requests for a decision from `decision.requested` events. */
export const contextDecisionRequests = pgTable(
  'context_decision_requests',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    title: text('title').notNull(),
    question: text('question').notNull().default(''),
    status: text('status').notNull().default('OPEN'),
    sourceMeetingId: text('source_meeting_id'),
    sourceDecisionId: text('source_decision_id'),
    requestedByUserId: text('requested_by_user_id'),
    requestedByName: text('requested_by_name'),
    requestedForUserId: text('requested_for_user_id'),
    requestedForProfile: text('requested_for_profile'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgStatusIdx: index('context_decision_requests_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
  }),
);

/** How users acted on suggestions (`suggestion.reviewed` / `suggestion.feedback`). */
export const contextSuggestionOutcomes = pgTable(
  'context_suggestion_outcomes',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id').notNull(),
    userId: text('user_id').notNull(),
    suggestionId: text('suggestion_id').notNull(),
    suggestionType: text('suggestion_type'),
    suggestionTitle: text('suggestion_title'),
    action: text('action').notNull(),
    ruleId: text('rule_id'),
    meetingId: text('meeting_id'),
    titleModified: boolean('title_modified').notNull().default(false),
    priorityModified: boolean('priority_modified').notNull().default(false),
    dueDateModified: boolean('due_date_modified').notNull().default(false),
    assigneeModified: boolean('assignee_modified').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgUserIdx: index('context_suggestion_outcomes_org_user_idx').on(
      table.organizationId,
      table.userId,
    ),
  }),
);

/** What Flow has learned about an organization's vocabulary and habits. */
export const organizationContexts = pgTable('organization_contexts', {
  organizationId: text('organization_id').primaryKey(),
  terminology: jsonb('terminology').$type<string[]>().notNull().default([]),
  commonTopics: jsonb('common_topics').$type<string[]>().notNull().default([]),
  decisionFramework: text('decision_framework').notNull().default(''),
  communicationPreferences: jsonb('communication_preferences')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  teamPatterns: jsonb('team_patterns').$type<Record<string, unknown>>().notNull().default({}),
  priorityBias: text('priority_bias').notNull().default('neutral'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Files users upload so Flow can read them in chat. */
export const hubDocuments = pgTable(
  'hub_documents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    ownerId: text('owner_id').notNull(),
    ownerName: text('owner_name').notNull(),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    size: integer('size').notNull(),
    access: text('access').$type<'private' | 'workspace'>().notNull().default('private'),
    availableToAi: boolean('available_to_ai').notNull().default(true),
    status: text('status')
      .$type<'processing' | 'ready' | 'failed' | 'deleting'>()
      .notNull()
      .default('processing'),
    origin: text('origin').$type<'chat' | 'hub'>().notNull().default('hub'),
    error: text('error'),
    warning: text('warning'),
    storageUrl: text('storage_url'),
    lease: text('lease'),
    // Epoch milliseconds, compared with Date.now().
    leaseUntil: bigint('lease_until', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgCreatedIdx: index('hub_documents_org_created_idx').on(table.organizationId, table.createdAt),
  }),
);

export const hubDocumentSections = pgTable(
  'hub_document_sections',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => hubDocuments.id, { onDelete: 'cascade' }),
    index: integer('index').notNull(),
    label: text('label').notNull(),
    content: text('content').notNull(),
    embedding: vector('embedding'),
  },
  (table) => ({
    documentIdx: index('hub_document_sections_document_idx').on(table.documentId, table.index),
  }),
);

/** Which documents a chat uses. Keyed `${organizationId}:${userId}:${conversationId}`. */
export const documentChatContexts = pgTable('document_chat_contexts', {
  id: text('id').primaryKey(),
  selectedIds: jsonb('selected_ids').$type<string[]>().notNull().default([]),
  excludedIds: jsonb('excluded_ids').$type<string[]>().notNull().default([]),
  automatic: boolean('automatic').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Company brain: text an organization gave Flow to search (Granola notes, pasted text). */
export const companyBrainSources = pgTable(
  'company_brain_sources',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    createdBy: text('created_by').notNull(),
    title: text('title').notNull(),
    sourceType: text('source_type').notNull(),
    sourceRef: text('source_ref'),
    meetingId: text('meeting_id'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    status: text('status').$type<'ready' | 'removed'>().notNull().default('ready'),
    content: text('content'),
    contentHash: text('content_hash').notNull(),
    characterCount: integer('character_count').notNull().default(0),
    chunkCount: integer('chunk_count').notNull().default(0),
    version: integer('version').notNull().default(1),
    removedBy: text('removed_by'),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgUpdatedIdx: index('company_brain_sources_org_updated_idx').on(
      table.organizationId,
      table.updatedAt,
    ),
  }),
);

export const companyBrainChunks = pgTable(
  'company_brain_chunks',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => companyBrainSources.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    embedding: vector('embedding'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sourceIdx: index('company_brain_chunks_source_idx').on(table.sourceId, table.chunkIndex),
    orgIdx: index('company_brain_chunks_org_idx').on(table.organizationId),
  }),
);

/**
 * One row per Memgraph node type the one-off context copy has finished, so a
 * re-run knows documents were already copied and doesn't restore deleted ones.
 */
export const memgraphCopyMarkers = pgTable('memgraph_copy_markers', {
  label: text('label').primaryKey(),
  copiedAt: timestamp('copied_at', { withTimezone: true }).notNull().defaultNow(),
});

export type ContextDecision = InferSelectModel<typeof contextDecisions>;
export type HubDocument = InferSelectModel<typeof hubDocuments>;
export type CompanyBrainSource = InferSelectModel<typeof companyBrainSources>;
