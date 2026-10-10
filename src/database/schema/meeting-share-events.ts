import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { meetings } from './meetings';
import { createId } from './utils';

/** Every place a meeting can be sent from Collabute. */
export const MEETING_SHARE_CHANNELS = ['slack', 'teams', 'email', 'link'] as const;
export type MeetingShareChannel = (typeof MEETING_SHARE_CHANNELS)[number];

/**
 * A meeting summary a person sent outside Collabute (Share to Slack, Share to
 * Teams, a Gmail draft). Feeds the meeting trail.
 *
 * Not to be confused with meeting_shares, meeting-service's share-link table
 * (tokens and content snapshots), which the trail reads for copied links.
 * Proactive follow-up messages live in slack_suggestions / teams_suggestions.
 */
export const meetingShareEvents = pgTable(
  'meeting_share_events',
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
    orgMeetingIdx: index('meeting_share_events_org_meeting_idx').on(
      table.organizationId,
      table.meetingId,
    ),
  }),
);

export const meetingShareEventsRelations = relations(meetingShareEvents, ({ one }) => ({
  meeting: one(meetings, {
    fields: [meetingShareEvents.meetingId],
    references: [meetings.id],
  }),
  sharedBy: one(users, {
    fields: [meetingShareEvents.sharedByUserId],
    references: [users.id],
  }),
}));

export type MeetingShareEvent = InferSelectModel<typeof meetingShareEvents>;
