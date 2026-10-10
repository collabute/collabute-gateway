import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { meetings } from './meetings';
import { createId } from './utils';

/** Every place a meeting can be sent. v1 records Slack and Teams. */
export const MEETING_SHARE_CHANNELS = ['slack', 'teams', 'email', 'link'] as const;
export type MeetingShareChannel = (typeof MEETING_SHARE_CHANNELS)[number];

/**
 * A meeting summary sent outside Collabute by a person (Share to Slack, Share
 * to Teams, and later email and copied links). Feeds the meeting trail.
 * Proactive follow-up messages live in slack_suggestions / teams_suggestions.
 */
export const meetingShares = pgTable(
  'meeting_shares',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').notNull(),
    sharedByUserId: text('shared_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    channel: text('channel').notNull().$type<MeetingShareChannel>(),
    // Human label for the destination: "#launch", "Sara Chen", "dana@acme.com".
    targetLabel: text('target_label'),
    // Provider reference: Slack "channelId:ts", Teams message id, email id.
    externalRef: text('external_ref'),
    url: text('url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    orgMeetingIdx: index('meeting_shares_org_meeting_idx').on(
      table.organizationId,
      table.meetingId,
    ),
  }),
);

export const meetingSharesRelations = relations(meetingShares, ({ one }) => ({
  meeting: one(meetings, {
    fields: [meetingShares.meetingId],
    references: [meetings.id],
  }),
  sharedBy: one(users, {
    fields: [meetingShares.sharedByUserId],
    references: [users.id],
  }),
}));

export type MeetingShare = InferSelectModel<typeof meetingShares>;
