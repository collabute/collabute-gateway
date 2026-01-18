import { pgTable, text, timestamp, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { meetings } from './meetings';
import { users } from './auth';

export const meetingConversations = pgTable(
  'meeting_conversations',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    meetingId: text('meeting_id').notNull(),
    userId: text('user_id').notNull(),
    role: text('role').notNull().$type<'user' | 'assistant'>(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    meetingIdIdx: index('meeting_conversations_meeting_id_idx').on(
      table.meetingId,
    ),
    userIdIdx: index('meeting_conversations_user_id_idx').on(table.userId),
    meetingUserIdx: index('meeting_conversations_meeting_user_idx').on(
      table.meetingId,
      table.userId,
    ),
  }),
);

export const meetingConversationsRelations = relations(
  meetingConversations,
  ({ one }) => ({
    meeting: one(meetings, {
      fields: [meetingConversations.meetingId],
      references: [meetings.id],
    }),
    user: one(users, {
      fields: [meetingConversations.userId],
      references: [users.id],
    }),
  }),
);
