import { relations, type InferSelectModel } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const GRANOLA_IMPORT_SOURCES = ['api', 'csv'] as const;
export type GranolaImportSource = (typeof GRANOLA_IMPORT_SOURCES)[number];

export const GRANOLA_IMPORT_JOB_STATUSES = [
  'draft',
  'queued',
  'running',
  'completed',
  'failed',
] as const;
export type GranolaImportJobStatus = (typeof GRANOLA_IMPORT_JOB_STATUSES)[number];

export const GRANOLA_IMPORT_ITEM_STATUSES = ['pending', 'imported', 'skipped', 'failed'] as const;
export type GranolaImportItemStatus = (typeof GRANOLA_IMPORT_ITEM_STATUSES)[number];

export interface GranolaImportItemMetadata {
  occurredAt: string | null;
  attendees: string[];
  folders: string[];
  webUrl: string | null;
}

/**
 * Personal Granola API keys. Granola keys are user-scoped, so one row per
 * user per organization. `encryptedApiKey` holds TokenEncryptionService ciphertext.
 */
export const granolaConnections = pgTable(
  'granola_connections',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    keyLastFour: text('key_last_four').notNull(),
    validatedAt: timestamp('validated_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('granola_connections_org_user_uidx').on(table.organizationId, table.userId),
  ],
);

/**
 * One Granola → company brain import. Created as `draft` by the preview step,
 * moved to `queued` when the user confirms, then driven by the Inngest worker.
 */
export const granolaImportJobs = pgTable(
  'granola_import_jobs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    source: text('source').$type<GranolaImportSource>().notNull(),
    status: text('status').$type<GranolaImportJobStatus>().notNull().default('draft'),
    /** Granola list cursor to resume collection from; null once the list is exhausted. */
    listCursor: text('list_cursor'),
    listExhausted: boolean('list_exhausted').notNull().default(false),
    total: integer('total').notNull().default(0),
    imported: integer('imported').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('granola_import_jobs_org_user_idx').on(table.organizationId, table.userId),
    index('granola_import_jobs_status_idx').on(table.status),
  ],
);

/**
 * One Granola note inside a job. API jobs store only list metadata until the
 * worker fetches the note body; CSV jobs store the full content up front.
 */
export const granolaImportItems = pgTable(
  'granola_import_items',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    jobId: text('job_id')
      .notNull()
      .references(() => granolaImportJobs.id, { onDelete: 'cascade' }),
    /** Granola note id (`not_*`) or a CSV-derived stable id. */
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    content: text('content'),
    metadata: jsonb('metadata').$type<GranolaImportItemMetadata>(),
    status: text('status').$type<GranolaImportItemStatus>().notNull().default('pending'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('granola_import_items_job_external_uidx').on(table.jobId, table.externalId),
    index('granola_import_items_job_status_idx').on(table.jobId, table.status),
  ],
);

export const granolaConnectionsRelations = relations(granolaConnections, ({ one }) => ({
  organization: one(organization, {
    fields: [granolaConnections.organizationId],
    references: [organization.id],
  }),
  user: one(user, { fields: [granolaConnections.userId], references: [user.id] }),
}));

export const granolaImportJobsRelations = relations(granolaImportJobs, ({ one, many }) => ({
  organization: one(organization, {
    fields: [granolaImportJobs.organizationId],
    references: [organization.id],
  }),
  user: one(user, { fields: [granolaImportJobs.userId], references: [user.id] }),
  items: many(granolaImportItems),
}));

export const granolaImportItemsRelations = relations(granolaImportItems, ({ one }) => ({
  job: one(granolaImportJobs, {
    fields: [granolaImportItems.jobId],
    references: [granolaImportJobs.id],
  }),
}));

export type GranolaConnection = InferSelectModel<typeof granolaConnections>;
export type GranolaImportJob = InferSelectModel<typeof granolaImportJobs>;
export type GranolaImportItem = InferSelectModel<typeof granolaImportItems>;
