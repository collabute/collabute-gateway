import { type InferSelectModel, sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { createId } from './utils';

export type EmailContentFormat = 'mjml' | 'html';

/** Email templates saved from the admin composer. Built-in layouts live in code. */
export const emailTemplates = pgTable(
  'email_templates',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    name: text('name').notNull(),
    description: text('description'),
    category: text('category').notNull().default('custom'),
    format: text('format').$type<EmailContentFormat>().notNull().default('mjml'),
    subject: text('subject').notNull().default(''),
    preheader: text('preheader'),
    mjml: text('mjml'),
    html: text('html').notNull().default(''),
    text: text('text').notNull().default(''),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    updatedAtIdx: index('email_templates_updated_at_idx').on(table.updatedAt),
  }),
);

export interface EmailAudienceDefinition {
  kind: 'all' | 'plan' | 'paying' | 'trial' | 'coupon' | 'list';
  plans?: string[];
  emails?: string[];
}

/** A draft or a one-off send built in the admin composer. */
export const emailCampaigns = pgTable(
  'email_campaigns',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    name: text('name').notNull(),
    templateId: text('template_id'),
    status: text('status').notNull().default('draft'),
    format: text('format').$type<EmailContentFormat>().notNull().default('mjml'),
    subject: text('subject').notNull().default(''),
    preheader: text('preheader'),
    mjml: text('mjml'),
    html: text('html').notNull().default(''),
    text: text('text').notNull().default(''),
    fromName: text('from_name').notNull().default('Collabute'),
    replyTo: text('reply_to').notNull().default('behrooz@collabute.com'),
    audience: jsonb('audience').$type<EmailAudienceDefinition>().notNull().default({ kind: 'all' }),
    campaignTag: text('campaign_tag').notNull(),
    contentHash: text('content_hash'),
    totalCount: integer('total_count').notNull().default(0),
    testSentAt: timestamp('test_sent_at', { withTimezone: true }),
    queuedAt: timestamp('queued_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    campaignTagUidx: uniqueIndex('email_campaigns_campaign_tag_uidx').on(table.campaignTag),
    statusIdx: index('email_campaigns_status_idx').on(table.status),
  }),
);

/** The recipients snapshotted when a campaign is sent; the runner works through them. */
export const emailCampaignRecipients = pgTable(
  'email_campaign_recipients',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => emailCampaigns.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    firstName: text('first_name'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sesMessageId: text('ses_message_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    campaignEmailUidx: uniqueIndex('email_campaign_recipients_campaign_email_uidx').on(
      table.campaignId,
      table.email,
    ),
    campaignStatusIdx: index('email_campaign_recipients_campaign_status_idx').on(
      table.campaignId,
      table.status,
    ),
  }),
);

export interface EmailAutomationCondition {
  key: string;
  negate: boolean;
}

/** "When <event>, wait <delay>, only if <conditions>, send <email>". Always created switched off. */
export const emailAutomations = pgTable(
  'email_automations',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    presetKey: text('preset_key'),
    name: text('name').notNull(),
    description: text('description'),
    enabled: boolean('enabled').notNull().default(false),
    enabledAt: timestamp('enabled_at', { withTimezone: true }),
    triggerEvent: text('trigger_event').notNull(),
    delayMinutes: integer('delay_minutes').notNull().default(0),
    conditions: jsonb('conditions').$type<EmailAutomationCondition[]>().notNull().default([]),
    exitConditions: jsonb('exit_conditions')
      .$type<EmailAutomationCondition[]>()
      .notNull()
      .default([]),
    frequency: text('frequency').notNull().default('once'),
    kind: text('kind').notNull().default('marketing'),
    format: text('format').$type<EmailContentFormat>().notNull().default('mjml'),
    subject: text('subject').notNull().default(''),
    preheader: text('preheader'),
    mjml: text('mjml'),
    html: text('html').notNull().default(''),
    text: text('text').notNull().default(''),
    fromName: text('from_name').notNull().default('Collabute'),
    replyTo: text('reply_to').notNull().default('behrooz@collabute.com'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    presetKeyUidx: uniqueIndex('email_automations_preset_key_uidx')
      .on(table.presetKey)
      .where(sql`${table.presetKey} IS NOT NULL`),
    triggerIdx: index('email_automations_trigger_idx').on(table.triggerEvent, table.enabled),
  }),
);

/**
 * Domain events automations can start from (signup, Stripe billing changes,
 * invites, integrations). Recorded whether or not an automation listens, so
 * the runner can enrol people the moment an automation is on.
 */
export const emailAutomationEvents = pgTable(
  'email_automation_events',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    name: text('name').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /** Set when the person is not a user yet, e.g. the invitee of a team invite. */
    email: text('email'),
    data: jsonb('data').$type<Record<string, string>>().notNull().default({}),
    dedupeKey: text('dedupe_key').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dedupeKeyUidx: uniqueIndex('email_automation_events_dedupe_key_uidx').on(table.dedupeKey),
    pendingIdx: index('email_automation_events_pending_idx')
      .on(table.occurredAt)
      .where(sql`${table.processedAt} IS NULL`),
  }),
);

/** One person going through one automation: waiting until send_at, then sent, exited or skipped. */
export const emailAutomationRuns = pgTable(
  'email_automation_runs',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    automationId: text('automation_id')
      .notNull()
      .references(() => emailAutomations.id, { onDelete: 'cascade' }),
    eventId: text('event_id').references(() => emailAutomationEvents.id, { onDelete: 'set null' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    firstName: text('first_name'),
    data: jsonb('data').$type<Record<string, string>>().notNull().default({}),
    dedupeKey: text('dedupe_key').notNull(),
    status: text('status').notNull().default('waiting'),
    reason: text('reason'),
    sendAt: timestamp('send_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    sesMessageId: text('ses_message_id'),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => ({
    automationDedupeUidx: uniqueIndex('email_automation_runs_automation_dedupe_uidx').on(
      table.automationId,
      table.dedupeKey,
    ),
    dueIdx: index('email_automation_runs_due_idx').on(table.status, table.sendAt),
    automationStatusIdx: index('email_automation_runs_automation_status_idx').on(
      table.automationId,
      table.status,
    ),
  }),
);

/** A short lease so only one gateway instance runs the email sender at a time. */
export const emailRunnerLeases = pgTable('email_runner_leases', {
  name: text('name').primaryKey(),
  holder: text('holder').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export type EmailTemplateRow = InferSelectModel<typeof emailTemplates>;
export type EmailCampaignRow = InferSelectModel<typeof emailCampaigns>;
export type EmailCampaignRecipientRow = InferSelectModel<typeof emailCampaignRecipients>;
export type EmailAutomationRow = InferSelectModel<typeof emailAutomations>;
export type EmailAutomationEventRow = InferSelectModel<typeof emailAutomationEvents>;
export type EmailAutomationRunRow = InferSelectModel<typeof emailAutomationRuns>;
