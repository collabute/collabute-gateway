import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * Read-only view of meeting-service's share links (the meeting_shares table:
 * tokens and content snapshots). Not in the schema index, so drizzle-kit never
 * generates anything for it. The trail lists each link created as a "copied
 * link" step and never reads the token; recap emails read the token of the
 * active link to build its URL.
 */
export const meetingShareLinksReadModel = pgTable('meeting_shares', {
  id: text('id').primaryKey(),
  meetingId: text('meeting_id').notNull(),
  organizationId: text('organization_id').notNull(),
  token: text('token').notNull(),
  accessMode: text('access_mode').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
