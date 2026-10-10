import { type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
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
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    emailIdx: index('startup_grant_applications_email_idx').on(table.email),
    createdAtIdx: index('startup_grant_applications_created_at_idx').on(table.createdAt),
  }),
);

export type StartupGrantApplication = InferSelectModel<typeof startupGrantApplications>;
