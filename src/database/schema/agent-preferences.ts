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
    userIdIdx: index('agent_preference_userId_idx').on(table.userId),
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
