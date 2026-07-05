import { type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { emailLogStatusEnum, userNotificationTypeEnum } from './enums';
import { organizations, users } from './auth';
import { createId } from './utils';

export const emailLog = pgTable(
  'email_log',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    dedupeKey: text('dedupe_key').notNull(),
    notificationType: userNotificationTypeEnum('notification_type'),
    category: text('category'),
    resendMessageId: text('resend_message_id'),
    status: emailLogStatusEnum('status').notNull().default('PENDING'),
    error: text('error'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dedupeKeyUidx: uniqueIndex('email_log_dedupe_key_uidx').on(table.dedupeKey),
    userIdIdx: index('email_log_user_id_idx').on(table.userId),
  }),
);

export type EmailLog = InferSelectModel<typeof emailLog>;
