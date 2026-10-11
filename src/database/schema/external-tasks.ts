import { relations, sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  taskProviderTypeEnum,
  normalizedTaskStatusEnum,
  normalizedTaskPriorityEnum,
} from './enums';
import { organizations, users } from './auth';
import { tasks } from './tasks';
import { taskProviderConnections } from './task-providers';
import { createId } from './utils';

// Cached external tasks from providers (Linear issues, Jira tickets, etc.)
export const externalTasks = pgTable(
  'external_tasks',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Provider reference
    providerType: taskProviderTypeEnum('provider_type').notNull(),
    connectionId: text('connection_id').notNull(),

    // External identifiers
    externalId: text('external_id').notNull(),
    externalKey: text('external_key').notNull(), // "ENG-123", "PROJ-456"
    externalUrl: text('external_url').notNull(),

    // Normalized task data
    title: text('title').notNull(),
    description: text('description'),

    status: normalizedTaskStatusEnum('status').notNull(),
    priority: normalizedTaskPriorityEnum('priority').notNull().default('NONE'),

    // User mappings
    assigneeUserId: text('assignee_user_id'), // Platform user (if mapped)
    assigneeExternalId: text('assignee_external_id'), // Provider user ID
    assigneeName: text('assignee_name'), // Display name from provider
    assigneeAvatarUrl: text('assignee_avatar_url'), // Avatar URL from provider
    reporterExternalId: text('reporter_external_id'),

    dueDate: timestamp('due_date', { withTimezone: true }),

    // Reminder dedupe tracking
    dueSoonReminderSentAt: timestamp('due_soon_reminder_sent_at', { withTimezone: true }),
    overdueReminderSentAt: timestamp('overdue_reminder_sent_at', { withTimezone: true }),

    projectId: text('project_id'),
    projectName: text('project_name'),

    // Provider-specific data (labels, custom fields, comments, etc.)
    providerMetadata: jsonb('provider_metadata').$type<Record<string, unknown>>(),

    // Sync tracking
    syncDirection: text('sync_direction')
      .$type<'inbound' | 'outbound' | 'bidirectional'>()
      .notNull()
      .default('inbound'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).notNull(),
    syncVersion: integer('sync_version').notNull().default(1), // Optimistic locking

    // Link to internal task (if created from Collabute meeting)
    internalTaskId: text('internal_task_id'),

    // Where Collabute created this task from, for the meeting trail. Set when a
    // follow-up (task suggestion) or a detected meeting action creates the task.
    sourceMeetingId: text('source_meeting_id'),
    sourceSuggestionId: text('source_suggestion_id'),
    sourceActionId: text('source_action_id'),
    sourceSegmentId: text('source_segment_id'),
    // Seconds from the start of the meeting.
    sourceStartTime: real('source_start_time'),

    // Provider timestamps
    externalCreatedAt: timestamp('external_created_at', { withTimezone: true }),
    externalUpdatedAt: timestamp('external_updated_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    organizationId: text('organization_id').notNull(),
  },
  (table) => ({
    externalIdUnique: unique('external_tasks_connection_external_id').on(
      table.connectionId,
      table.externalId,
    ),
    connectionIdIdx: index('external_tasks_connection_id_idx').on(table.connectionId),
    statusIdx: index('external_tasks_status_idx').on(table.status),
    assigneeIdx: index('external_tasks_assignee_idx').on(table.assigneeUserId),
    internalTaskIdx: index('external_tasks_internal_task_idx').on(table.internalTaskId),
    externalKeyIdx: index('external_tasks_external_key_idx').on(table.externalKey),
    // Composite index for the primary filtered query pattern
    orgStatusUpdatedIdx: index('external_tasks_org_status_updated_idx').on(
      table.organizationId,
      table.status,
      table.externalUpdatedAt,
    ),
    orgProjectIdx: index('external_tasks_org_project_idx').on(
      table.organizationId,
      table.projectId,
    ),
    orgSourceMeetingIdx: index('external_tasks_org_source_meeting_idx').on(
      table.organizationId,
      table.sourceMeetingId,
    ),
    // One ticket per meeting smart action, even if two dispatches race.
    orgSourceActionUnique: uniqueIndex('external_tasks_org_source_action_unique')
      .on(table.organizationId, table.sourceActionId)
      .where(sql`${table.sourceActionId} is not null`),
  }),
);

export const externalTasksRelations = relations(externalTasks, ({ one }) => ({
  organization: one(organizations, {
    fields: [externalTasks.organizationId],
    references: [organizations.id],
  }),
  connection: one(taskProviderConnections, {
    fields: [externalTasks.connectionId],
    references: [taskProviderConnections.id],
  }),
  assignee: one(users, {
    fields: [externalTasks.assigneeUserId],
    references: [users.id],
  }),
  internalTask: one(tasks, {
    fields: [externalTasks.internalTaskId],
    references: [tasks.id],
  }),
}));
