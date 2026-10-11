import { pgTable, real, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Read-only view of task-service's task_suggestions table (follow-ups).
 *
 * The table is owned by task-service and no longer declared in the gateway
 * schema index, so drizzle-kit never sees this file: it must not generate or
 * alter anything. Only the columns the meeting trail reads are listed.
 */
export const taskSuggestionsReadModel = pgTable('task_suggestions', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull(),
  title: text('title').notNull(),
  sourceMeetingId: text('source_meeting_id'),
  sourceContext: text('source_context'),
  sourceSegmentId: text('source_segment_id'),
  sourceStartTime: real('source_start_time'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
