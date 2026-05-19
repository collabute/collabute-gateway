import { type InferSelectModel } from 'drizzle-orm';
import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { user } from './auth';

export const agentPreference = pgTable(
  'agent_preference',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    autonomyLevel: integer('autonomy_level').default(0).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    userCategoryUidx: uniqueIndex('agent_preference_user_category_uidx').on(
      table.userId,
      table.category,
    ),
  }),
);

export type AgentPreference = InferSelectModel<typeof agentPreference>;

export const AGENT_CATEGORIES = [
  'pre-meeting-briefing',
  'post-meeting-share',
  'meeting-quality',
  'task-triage',
  'stale-task-detection',
  'decision-to-task',
  'weekly-digest',
  'decision-tracker',
  'topic-intelligence',
] as const;

export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

export const AI_BEHAVIOR_PROACTIVITY_LEVELS = [
  'only_when_asked',
  'suggest',
  'proactive',
] as const;

export type AiBehaviorProactivityLevel = (typeof AI_BEHAVIOR_PROACTIVITY_LEVELS)[number];

export const AI_BEHAVIOR_RESPONSE_STYLES = ['concise', 'detailed'] as const;

export type AiBehaviorResponseStyle = (typeof AI_BEHAVIOR_RESPONSE_STYLES)[number];

export const aiBehaviorPreferences = pgTable(
  'ai_behavior_preferences',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    proactivityLevel: text('proactivity_level').default('suggest').notNull(),
    responseStyle: text('response_style').default('concise').notNull(),
    focusDomains: text('focus_domains').array().notNull().default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => ({
    userIdUidx: uniqueIndex('ai_behavior_preferences_user_id_uidx').on(table.userId),
  }),
);

export type AiBehaviorPreferences = InferSelectModel<typeof aiBehaviorPreferences>;
