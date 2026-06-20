import { type InferSelectModel, relations } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { createId } from './utils';
import { organization, user } from './auth';
import type {
  BehaviorEventCategory,
  BehaviorEventSource,
} from '@/intelligence/context-graph/interfaces/behavior-learning.interface';

export const behaviorEvents = pgTable(
  'behavior_events',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    category: text('category').notNull().$type<BehaviorEventCategory>(),
    eventType: text('event_type').notNull(),
    source: text('source').notNull().default('desktop').$type<BehaviorEventSource>(),
    surface: text('surface'),
    targetType: text('target_type'),
    targetId: text('target_id'),
    sessionId: text('session_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userOccurredAtIdx: index('behavior_events_user_occurred_at_idx').on(
      table.userId,
      table.occurredAt,
    ),
    orgCategoryOccurredAtIdx: index('behavior_events_org_category_occurred_at_idx').on(
      table.organizationId,
      table.category,
      table.occurredAt,
    ),
    sessionIdx: index('behavior_events_session_idx').on(table.sessionId),
    targetIdx: index('behavior_events_target_idx').on(table.targetType, table.targetId),
  }),
);

export const behaviorEventsRelations = relations(behaviorEvents, ({ one }) => ({
  user: one(user, {
    fields: [behaviorEvents.userId],
    references: [user.id],
  }),
  organization: one(organization, {
    fields: [behaviorEvents.organizationId],
    references: [organization.id],
  }),
}));

export type BehaviorEvent = InferSelectModel<typeof behaviorEvents>;
