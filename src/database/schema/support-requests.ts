import { type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createId } from './utils';

/** Messages from the landing contact form, answered from the platform admin page. */
export const supportRequests = pgTable(
  'support_requests',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    type: text('type').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('open'),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('support_requests_email_idx').on(table.email),
    createdAtIdx: index('support_requests_created_at_idx').on(table.createdAt),
  }),
);

/** Replies sent to the requester from the team inbox. */
export const supportRequestReplies = pgTable(
  'support_request_replies',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    supportRequestId: text('support_request_id')
      .notNull()
      .references(() => supportRequests.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    sentBy: text('sent_by').notNull(),
    resendEmailId: text('resend_email_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    requestIdx: index('support_request_replies_request_idx').on(table.supportRequestId),
  }),
);

export type SupportRequest = InferSelectModel<typeof supportRequests>;
export type SupportRequestReply = InferSelectModel<typeof supportRequestReplies>;
