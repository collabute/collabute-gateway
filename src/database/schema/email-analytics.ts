import { type InferSelectModel, sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

/**
 * One row per email accepted by SES. Metadata is kept indefinitely; the
 * rendered body lives in `email_message_bodies` and expires after 30 days.
 */
export const emailMessages = pgTable(
  'email_messages',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    sesMessageId: text('ses_message_id').notNull(),
    template: text('template').notNull(),
    subject: text('subject').notNull(),
    fromAddress: text('from_address').notNull(),
    toAddresses: text('to_addresses').array().notNull().default([]),
    ccAddresses: text('cc_addresses').array().notNull().default([]),
    bccAddresses: text('bcc_addresses').array().notNull().default([]),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    organizationId: text('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    tags: jsonb('tags').$type<Record<string, string>>().notNull().default({}),
    status: text('status').notNull().default('sent'),
    lastEventAt: timestamp('last_event_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    firstOpenedAt: timestamp('first_opened_at', { withTimezone: true }),
    lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
    openCount: integer('open_count').notNull().default(0),
    firstClickedAt: timestamp('first_clicked_at', { withTimezone: true }),
    clickCount: integer('click_count').notNull().default(0),
    bouncedAt: timestamp('bounced_at', { withTimezone: true }),
    bounceType: text('bounce_type'),
    complainedAt: timestamp('complained_at', { withTimezone: true }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    sesMessageIdUidx: uniqueIndex('email_messages_ses_message_id_uidx').on(table.sesMessageId),
    sentAtIdx: index('email_messages_sent_at_idx').on(table.sentAt),
    templateSentAtIdx: index('email_messages_template_sent_at_idx').on(table.template, table.sentAt),
    statusIdx: index('email_messages_status_idx').on(table.status),
    userIdIdx: index('email_messages_user_id_idx').on(table.userId),
    toAddressesIdx: index('email_messages_to_addresses_idx').using('gin', table.toAddresses),
  }),
);

/**
 * Rendered HTML of a sent email, for the admin preview. It can carry customer
 * meeting content, so a daily job deletes rows once `expires_at` passes.
 */
export const emailMessageBodies = pgTable(
  'email_message_bodies',
  {
    messageId: text('message_id')
      .primaryKey()
      .references(() => emailMessages.id, { onDelete: 'cascade' }),
    html: text('html').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    expiresAtIdx: index('email_message_bodies_expires_at_idx').on(table.expiresAt),
  }),
);

/**
 * SES event-publishing events (send, delivery, open, click, bounce, ...).
 * `message_id` stays null until the matching email_messages row exists.
 * `dedupe_key` hashes the SES event payload, so an SNS redelivery lands once.
 */
export const emailEvents = pgTable(
  'email_events',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    messageId: text('message_id').references(() => emailMessages.id, { onDelete: 'cascade' }),
    sesMessageId: text('ses_message_id').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    type: text('type').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    recipients: text('recipients').array().notNull().default([]),
    link: text('link'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dedupeKeyUidx: uniqueIndex('email_events_dedupe_key_uidx').on(table.dedupeKey),
    messageIdOccurredAtIdx: index('email_events_message_id_occurred_at_idx').on(
      table.messageId,
      table.occurredAt,
    ),
    orphanSesMessageIdIdx: index('email_events_orphan_ses_message_id_idx')
      .on(table.sesMessageId)
      .where(sql`${table.messageId} IS NULL`),
  }),
);

export type EmailMessage = InferSelectModel<typeof emailMessages>;
export type EmailEvent = InferSelectModel<typeof emailEvents>;
