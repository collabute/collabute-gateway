import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { organizations, users } from './auth';
import { createId } from './utils';

export type ProactiveDeckSlot = 'morning' | 'afternoon' | 'night';
export type ProactiveDeckFreshness = 'cached' | 'generated' | 'stale';

export type ProactiveCardKind =
  | 'info'
  | 'action'
  | 'decision'
  | 'command'
  | 'meeting_prep'
  | 'continuation'
  | 'project_task';

export type ProjectHealthSignal = 'on_track' | 'at_risk' | 'blocked';

export interface ProactiveProjectTaskContent {
  projectId: string;
  projectName: string;
  provider: 'linear' | 'jira';
  health: ProjectHealthSignal;
  sprintStatus?: string;
  sprintDetail?: string;
  topBlocker?: { id: string; title: string; description?: string };
  overdueCount: number;
  openTaskCount: number;
  noDueCount: number;
  unassignedCount: number;
  unattendedCount: number;
  staleUnattendedCount: number;
}

export interface ProactiveCardRichContent {
  projectTask?: ProactiveProjectTaskContent;
}

export type ProactiveCardPriority = 'critical' | 'high' | 'normal' | 'low';

export type ProactiveCardSourceType =
  | 'meeting'
  | 'calendar'
  | 'slack'
  | 'linear'
  | 'jira'
  | 'integration'
  | 'mcp'
  | 'chat'
  | 'memory';

export interface ProactiveCardSource {
  type: string;
  id: string;
  title: string;
  url?: string;
}

export interface ProactiveCardTarget {
  label?: string;
  targetType:
    | 'task'
    | 'meeting'
    | 'calendar'
    | 'integration_settings'
    | 'chat'
    | 'mcp_setup'
    | 'url';
  targetId?: string;
  prompt?: string;
  url?: string;
}

export interface ProactiveCard {
  id: string;
  kind: ProactiveCardKind;
  title: string;
  body: string;
  priority: ProactiveCardPriority;
  confidence: number;
  sourceTypes: ProactiveCardSourceType[];
  sources: ProactiveCardSource[];
  cta?: ProactiveCardTarget;
  clickTarget: ProactiveCardTarget;
  richContent?: ProactiveCardRichContent;
}

export const proactiveDecks = pgTable(
  'proactive_decks',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    profile: text('profile').notNull(),
    localDate: text('local_date').notNull(),
    timezone: text('timezone').notNull(),
    slot: text('slot').notNull().$type<ProactiveDeckSlot>(),
    sourceHash: text('source_hash').notNull(),
    featuredCard: jsonb('featured_card').$type<ProactiveCard | null>(),
    cards: jsonb('cards').$type<ProactiveCard[]>().notNull().default([]),
    projectTaskCards: jsonb('project_task_cards').$type<ProactiveCard[]>().notNull().default([]),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    userSlotUnique: unique('proactive_decks_org_user_profile_date_slot_uidx').on(
      table.organizationId,
      table.userId,
      table.profile,
      table.localDate,
      table.slot,
    ),
    userDateIdx: index('proactive_decks_user_date_idx').on(table.userId, table.localDate),
    profileSlotDateIdx: index('proactive_decks_profile_slot_date_idx').on(
      table.profile,
      table.slot,
      table.localDate,
    ),
    expiresAtIdx: index('proactive_decks_expires_at_idx').on(table.expiresAt),
  }),
);

export const proactiveDecksRelations = relations(proactiveDecks, ({ one }) => ({
  organization: one(organizations, {
    fields: [proactiveDecks.organizationId],
    references: [organizations.id],
  }),
  user: one(users, {
    fields: [proactiveDecks.userId],
    references: [users.id],
  }),
}));

export type ProactiveDeckRecord = InferSelectModel<typeof proactiveDecks>;
