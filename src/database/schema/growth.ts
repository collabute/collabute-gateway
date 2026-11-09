import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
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
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

/**
 * Requests from collabute.ai/switch: someone paying for another voice app asks
 * for 30 days of Pro. Reviewed by hand (we ask for a receipt by email), capped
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('switch_requests_email_idx').on(table.email),
    statusIdx: index('switch_requests_status_idx').on(table.status),
  }),
);
