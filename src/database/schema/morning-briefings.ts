import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

export type MorningBriefingFreshness = 'cached' | 'generated' | 'stale';
export type MorningBriefingSourceType = 'task' | 'meeting' | 'decision' | 'blocker' | 'topic';

export interface MorningBriefingSource {
  type: MorningBriefingSourceType;
  id: string;
  title: string;
  url?: string;
}

export interface MorningBriefingAction {
  id: string;
  title: string;
  reason: string;
  priority: 'urgent' | 'high' | 'medium';
  actionType:
    | 'review_blocker'
    | 'respond_decision'
    | 'prioritize_task'
    | 'triage_backlog'
    | 'follow_up'
    | 'schedule_discussion';
  cta: {
    label: string;
    targetType: 'task' | 'meeting' | 'decision' | 'chat';
    targetId?: string;
    prompt?: string;
  };
  sources: MorningBriefingSource[];
  confidence: number;
}

export interface MorningBriefingPendingDecision {
  id: string;
  title: string;
  question: string;
  requestedByName: string | null;
  sourceMeetingId: string | null;
  sources: Array<{ type: 'meeting' | 'decision'; id: string; title: string }>;
}

export const morningBriefings = pgTable(
  'morning_briefings',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    profile: text('profile').notNull().default('pm'),
    localDate: text('local_date').notNull(),
    timezone: text('timezone').notNull(),
    sourceHash: text('source_hash').notNull().default(''),
    actions: jsonb('actions').$type<MorningBriefingAction[]>().notNull().default([]),
    activeBlockerCount: integer('active_blocker_count').notNull().default(0),
    pendingDecision: jsonb('pending_decision').$type<MorningBriefingPendingDecision | null>(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userDateUnique: unique('morning_briefings_org_user_date_profile_uidx').on(
      table.organizationId,
      table.userId,
      table.localDate,
      table.profile,
    ),
    userDateIdx: index('morning_briefings_user_date_idx').on(table.userId, table.localDate),
    profileDateIdx: index('morning_briefings_profile_date_idx').on(table.profile, table.localDate),
    expiresAtIdx: index('morning_briefings_expires_at_idx').on(table.expiresAt),
  }),
);

export const morningBriefingsRelations = relations(morningBriefings, ({ one }) => ({
  organization: one(organizations, {
    fields: [morningBriefings.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [morningBriefings.userId],
    references: [users.id],
  }),
}));

export type MorningBriefingRecord = InferSelectModel<typeof morningBriefings>;
