import { type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import {
  notificationSourceTypeEnum,
  userNotificationTypeEnum,
  type NotificationCategory,
  type NotificationDeliveryMode,
} from './enums';
import { organizations, users } from './auth';
import { createId } from './utils';

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').$type<NotificationCategory>().notNull(),
    deliveryMode: text('delivery_mode')
      .$type<NotificationDeliveryMode>()
      .notNull()
      .default('IMMEDIATE'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userCategoryUidx: uniqueIndex('notification_preferences_user_category_uidx').on(
      table.userId,
      table.category,
    ),
    userIdIdx: index('notification_preferences_user_id_idx').on(table.userId),
  }),
);

export const notificationDigestQueue = pgTable(
  'notification_digest_queue',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    category: text('category').$type<NotificationCategory>().notNull(),
    type: userNotificationTypeEnum('type').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    sourceType: notificationSourceTypeEnum('source_type'),
    sourceId: text('source_id'),
    actionUrl: text('action_url'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (table) => ({
    pendingIdx: index('notification_digest_queue_pending_idx').on(
      table.userId,
      table.category,
      table.deliveredAt,
    ),
    queuedAtIdx: index('notification_digest_queue_queued_at_idx').on(table.queuedAt),
  }),
);

export type NotificationPreference = InferSelectModel<typeof notificationPreferences>;
export type NotificationDigestQueueItem = InferSelectModel<typeof notificationDigestQueue>;
