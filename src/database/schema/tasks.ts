import { pgTable, text, timestamp, index, real } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { taskStatusEnum, taskPriorityEnum } from './enums';
import { meetings } from './meetings';
import { users } from './auth';

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    title: text('title').notNull(),
    description: text('description'),

    extractedText: text('extracted_text'),
    confidence: real('confidence'),

    status: taskStatusEnum('status').notNull().default('PENDING'),
    priority: taskPriorityEnum('priority').notNull().default('MEDIUM'),

    dueDate: timestamp('due_date', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    meetingId: text('meeting_id').notNull(),
    assigneeId: text('assignee_id'),
    createdById: text('created_by_id'),
  },
  (table) => ({
    meetingIdIdx: index('tasks_meeting_id_idx').on(table.meetingId),
    assigneeIdIdx: index('tasks_assignee_id_idx').on(table.assigneeId),
    statusIdx: index('tasks_status_idx').on(table.status),
  }),
);

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  meeting: one(meetings, {
    fields: [tasks.meetingId],
    references: [meetings.id],
  }),
  assignee: one(users, {
    fields: [tasks.assigneeId],
    references: [users.id],
    relationName: 'taskAssignee',
  }),
  createdBy: one(users, {
    fields: [tasks.createdById],
    references: [users.id],
    relationName: 'taskCreator',
  }),
  notifications: many(taskNotifications),
}));

import { taskNotifications } from './notifications';
