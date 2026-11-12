import {
  bigint,
  boolean,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { user } from './auth';

/**
 * Lifetime Flow words per user, reported by the desktop app after each take.
 * `activated_at` is set once, when the total first reaches the activation goal
 * (2,000 words): that is what unlocks referral gifts and affiliate bounties.
 */
export const flowActivation = pgTable('flow_activation', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  wordsTotal: integer('words_total').notNull().default(0),
  activatedAt: timestamp('activated_at', { withTimezone: true }),
  /** The user opted out of the team Flow leaderboard. */
  leaderboardHidden: boolean('leaderboard_hidden').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/**
 * Flow takes summed per user, local day (the user's timezone), app, category and
 * platform. Counts only, never text. Feeds Flow insights and the team leaderboard.
 * `app`/`category` are '' when the desktop didn't send them (older versions).
 */
export const flowDailyStats = pgTable(
  'flow_daily_stats',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    localDate: date('local_date', { mode: 'string' }).notNull(),
    app: text('app').notNull().default(''),
    category: text('category').notNull().default(''),
    platform: text('platform').notNull().default('desktop').$type<'desktop' | 'mobile'>(),
    words: integer('words').notNull().default(0),
    durationMs: bigint('duration_ms', { mode: 'number' }).notNull().default(0),
    fixes: integer('fixes').notNull().default(0),
    takes: integer('takes').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    // Leads with (user, date): per-user ranges and per-org sums over member ids.
    pk: primaryKey({
      name: 'flow_daily_stats_pk',
      columns: [table.userId, table.localDate, table.app, table.category, table.platform],
    }),
    // All users over the last 30 days, for the speed percentile.
    localDateIdx: index('flow_daily_stats_local_date_idx').on(table.localDate),
  }),
);

/**
 * Requests from collabute.ai/switch: someone paying for another voice app asks
 * for 30 days of Pro. Reviewed by hand (they upload a receipt with the form), capped
 * at a fixed number of approvals. pending → approved | rejected.
 */
export const switchRequests = pgTable(
  'switch_requests',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text('name').notNull(),
    email: text('email').notNull(),
    app: text('app').notNull(),
    plan: text('plan').notNull(),
    note: text('note'),
    status: text('status').notNull().default('pending'),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    compUntil: timestamp('comp_until', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    // Receipt the requester uploaded with the form, kept in the private documents bucket.
    receiptStorageUrl: text('receipt_storage_url'),
    receiptName: text('receipt_name'),
    receiptMimeType: text('receipt_mime_type'),
    receiptSize: integer('receipt_size'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('switch_requests_email_idx').on(table.email),
    statusIdx: index('switch_requests_status_idx').on(table.status),
  }),
);

/**
 * Obvee results shared by link (collabute.ai/s/<id>), readable with no login.
 * A snapshot of what the user saw (an answer or a finished task), never tool
 * payloads, so it survives the 3-session chat retention. Revocable.
 */
export const obveeShares = pgTable(
  'obvee_shares',
  {
    /** The public token in the link: 21 random URL-safe characters. */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().$type<'answer' | 'task'>(),
    /** home_chat_messages.id or agent_jobs.id. */
    sourceId: text('source_id').notNull(),
    title: text('title').notNull(),
    /** What the person asked Obvee (answers only). */
    ask: text('ask'),
    /** Obvee's answer or the task's result, as markdown. */
    body: text('body').notNull(),
    /** First name of the person who shared it. */
    authorName: text('author_name'),
    views: integer('views').notNull().default(0),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userSourceIdx: index('obvee_shares_user_source_idx').on(table.userId, table.kind, table.sourceId),
  }),
);
