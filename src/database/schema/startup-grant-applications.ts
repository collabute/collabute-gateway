import { type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { organization } from './auth';
import { createId } from './utils';

export const startupGrantApplications = pgTable(
  'startup_grant_applications',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text('name').notNull(),
    email: text('email').notNull(),
    company: text('company').notNull(),
    site: text('site').notNull(),
    // Application details. Nullable so older forms and rows stay valid.
    role: text('role'),
    teamSize: text('team_size'),
    stage: text('stage'),
    backer: text('backer'),
    useCase: text('use_case'),
    source: text('source'),
    status: text('status').notNull().default('pending'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    // Set on approval: the Stripe promotion code for 12 months free, and a hashed
    // single-use link token the founder uses to attach the grant to a workspace.
    promotionCodeId: text('promotion_code_id'),
    promotionCode: text('promotion_code'),
    claimTokenHash: text('claim_token_hash').unique(),
    claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
    claimedOrganizationId: text('claimed_organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    claimedByUserId: text('claimed_by_user_id'),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('startup_grant_applications_email_idx').on(table.email),
    createdAtIdx: index('startup_grant_applications_created_at_idx').on(table.createdAt),
    claimedOrgIdx: index('startup_grant_applications_claimed_org_idx').on(
      table.claimedOrganizationId,
    ),
  }),
);

export type StartupGrantApplication = InferSelectModel<typeof startupGrantApplications>;
