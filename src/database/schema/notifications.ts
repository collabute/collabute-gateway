import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { notificationChannelEnum, notificationStatusEnum } from './enums';
import { tasks } from './tasks';

export const taskNotifications = pgTable(
  'task_notifications',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    channel: notificationChannelEnum('channel').notNull(),
    status: notificationStatusEnum('status').notNull().default('PENDING'),

    slackChannelId: text('slack_channel_id'),
    slackMessageTs: text('slack_message_ts'),

    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    errorMessage: text('error_message'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),

    taskId: text('task_id').notNull(),
  },
  (table) => ({
    taskIdIdx: index('task_notifications_task_id_idx').on(table.taskId),
    statusIdx: index('task_notifications_status_idx').on(table.status),
  }),
);

export const taskNotificationsRelations = relations(
  taskNotifications,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskNotifications.taskId],
      references: [tasks.id],
    }),
  }),
);
