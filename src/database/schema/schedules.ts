import { relations, type InferSelectModel } from 'drizzle-orm';
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

export type ScheduleKind = 'ONE_SHOT' | 'RECURRING';

export type ScheduleStatus = 'active' | 'paused' | 'completed' | 'failed';

export type ScheduleSource = 'chat' | 'meeting' | 'manual';

export type ScheduleTrustMode = 'ask_first' | 'confirm_preview' | 'auto_execute';

export type ScheduleSpec =
  | { type: 'once'; runAt: string }
  | { type: 'cron'; expression: string }
  | { type: 'rrule'; rrule: string };

export type ScheduleDeadlineSpec = {
  /** Absolute ISO deadline for the next run window, or offset hours from run start. */
  type: 'absolute' | 'offset_hours';
  value: string | number;
};

export type ScheduleDelivery = {
  inbox?: boolean;
  email?: boolean;
  slack?: boolean;
  imessage?: boolean;
};

export type ScheduleContext = {
  teamId?: string | null;
  projectId?: string | null;
  meetingId?: string | null;
  taskIds?: string[];
  integrationFilters?: string[];
  routineId?: string | null;
};

export type ScheduleRunStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'partial';

export const schedules = pgTable(
  'schedules',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ScheduleKind>().notNull(),
    name: text('name').notNull(),
    prompt: text('prompt').notNull(),
    iconUrl: text('icon_url'),
    status: text('status').$type<ScheduleStatus>().notNull().default('active'),
    timezone: text('timezone').notNull().default('UTC'),
    scheduleSpec: jsonb('schedule_spec').$type<ScheduleSpec>().notNull(),
    deadlineSpec: jsonb('deadline_spec').$type<ScheduleDeadlineSpec | null>(),
    trustMode: text('trust_mode')
      .$type<ScheduleTrustMode>()
      .notNull()
      .default('auto_execute'),
    delivery: jsonb('delivery')
      .$type<ScheduleDelivery>()
      .notNull()
      .default({ inbox: true }),
    context: jsonb('context').$type<ScheduleContext | null>(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    source: text('source').$type<ScheduleSource>().notNull().default('chat'),
    sourceMeetingId: text('source_meeting_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    dueIdx: index('schedules_due_idx').on(table.status, table.nextRunAt),
    userIdx: index('schedules_user_idx').on(table.userId, table.status),
    orgIdx: index('schedules_org_idx').on(table.organizationId, table.status),
  }),
);

export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    scheduleId: text('schedule_id')
      .notNull()
      .references(() => schedules.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
    status: text('status').$type<ScheduleRunStatus>().notNull().default('pending'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    output: jsonb('output').$type<Record<string, unknown> | null>(),
    steps: jsonb('steps').$type<unknown[]>().notNull().default([]),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    scheduleRunUnique: unique('schedule_runs_schedule_scheduled_for_uidx').on(
      table.scheduleId,
      table.scheduledFor,
    ),
    scheduleIdx: index('schedule_runs_schedule_idx').on(table.scheduleId, table.createdAt),
    statusIdx: index('schedule_runs_status_idx').on(table.status, table.scheduledFor),
  }),
);

export const schedulesRelations = relations(schedules, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [schedules.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [schedules.userId],
    references: [users.id],
  }),
  runs: many(scheduleRuns),
}));

export const scheduleRunsRelations = relations(scheduleRuns, ({ one }) => ({
  schedule: one(schedules, {
    fields: [scheduleRuns.scheduleId],
    references: [schedules.id],
  }),
  organization: one(organizations, {
    fields: [scheduleRuns.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [scheduleRuns.userId],
    references: [users.id],
  }),
}));

export type ScheduleRecord = InferSelectModel<typeof schedules>;
export type ScheduleRunRecord = InferSelectModel<typeof scheduleRuns>;
