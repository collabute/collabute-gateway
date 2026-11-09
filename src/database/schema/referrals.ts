import { relations, type InferSelectModel } from 'drizzle-orm';
import { pgTable, text, timestamp, integer, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { referralStatusEnum, creditTransactionTypeEnum } from './enums';
import { user, organization } from './auth';

// ─── Referral ──────────────────────────────────────────────────────────────────

export const referral = pgTable(
  'referral',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    referrerUserId: text('referrer_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referredUserId: text('referred_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referredOrganizationId: text('referred_organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    status: referralStatusEnum('status').default('PENDING').notNull(),
    onboardedAt: timestamp('onboarded_at'),
    convertedAt: timestamp('converted_at'),
    seatCount: integer('seat_count'),
    // The referred person dictated their first 2,000 Flow words, so both get a month of Pro.
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    referrerRewardedAt: timestamp('referrer_rewarded_at', { withTimezone: true }),
    referredRewardedAt: timestamp('referred_rewarded_at', { withTimezone: true }),
    // When each side saw the gift card in the app.
    referrerGiftSeenAt: timestamp('referrer_gift_seen_at', { withTimezone: true }),
    referredGiftSeenAt: timestamp('referred_gift_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    referrerIdx: index('referral_referrer_idx').on(table.referrerUserId),
    referredIdx: index('referral_referred_idx').on(table.referredUserId),
  }),
);

// ─── Credit Account ────────────────────────────────────────────────────────────

export const creditAccount = pgTable(
  'credit_account',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .unique()
      .references(() => organization.id, { onDelete: 'cascade' }),
    balanceCents: integer('balance_cents').default(0).notNull(),
    lifetimeEarnedCents: integer('lifetime_earned_cents').default(0).notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    orgUidx: uniqueIndex('credit_account_org_uidx').on(table.organizationId),
  }),
);

// ─── Credit Transaction ────────────────────────────────────────────────────────

export const creditTransaction = pgTable(
  'credit_transaction',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    creditAccountId: text('credit_account_id')
      .notNull()
      .references(() => creditAccount.id, { onDelete: 'cascade' }),
    type: creditTransactionTypeEnum('type').notNull(),
    amountCents: integer('amount_cents').notNull(),
    balanceAfterCents: integer('balance_after_cents').notNull(),
    referralId: text('referral_id').references(() => referral.id, { onDelete: 'set null' }),
    description: text('description').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    accountIdx: index('credit_tx_account_idx').on(table.creditAccountId),
    typeIdx: index('credit_tx_type_idx').on(table.type),
    createdIdx: index('credit_tx_created_idx').on(table.createdAt),
  }),
);

// ─── Relations ─────────────────────────────────────────────────────────────────

export const referralRelations = relations(referral, ({ one }) => ({
  referrer: one(user, {
    fields: [referral.referrerUserId],
    references: [user.id],
    relationName: 'referrer',
  }),
  referred: one(user, {
    fields: [referral.referredUserId],
    references: [user.id],
    relationName: 'referred',
  }),
  referredOrganization: one(organization, {
    fields: [referral.referredOrganizationId],
    references: [organization.id],
  }),
}));

export const creditAccountRelations = relations(creditAccount, ({ one, many }) => ({
  organization: one(organization, {
    fields: [creditAccount.organizationId],
    references: [organization.id],
  }),
  transactions: many(creditTransaction),
}));

export const creditTransactionRelations = relations(creditTransaction, ({ one }) => ({
  creditAccount: one(creditAccount, {
    fields: [creditTransaction.creditAccountId],
    references: [creditAccount.id],
  }),
  referral: one(referral, {
    fields: [creditTransaction.referralId],
    references: [referral.id],
  }),
}));

// ─── Types ─────────────────────────────────────────────────────────────────────

export type Referral = InferSelectModel<typeof referral>;
export type CreditAccount = InferSelectModel<typeof creditAccount>;
export type CreditTransaction = InferSelectModel<typeof creditTransaction>;
