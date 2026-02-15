import {
  pgTable,
  text,
  timestamp,
  index,
  jsonb,
  customType,
  integer,
  real,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { organizations } from './auth';

// Custom type for pgvector (1536 dimensions for OpenAI embeddings)
const vector = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(1536)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    return JSON.parse(value);
  },
});

// Insight types
export type ProductInsightType =
  | 'pain_point'
  | 'feature_request'
  | 'user_quote'
  | 'theme'
  | 'trend';

// Trend direction
export type TrendDirection = 'increasing' | 'stable' | 'decreasing';

// Effort estimate
export type EffortEstimate = 'small' | 'medium' | 'large' | 'xlarge';

// Product insights table - aggregated insights from feedback
export const productInsights = pgTable(
  'product_insights',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Insight type
    insightType: text('insight_type').notNull().$type<ProductInsightType>(),
    category: text('category'), // 'onboarding', 'billing', 'features', etc.

    // Content
    title: text('title').notNull(),
    description: text('description'),
    summary: text('summary'), // AI-generated summary

    // Aggregation data
    frequency: integer('frequency').notNull().default(1), // How many times mentioned
    uniqueUsers: integer('unique_users').notNull().default(1),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),

    // Trend analysis
    trend: text('trend').$type<TrendDirection>(),
    trendScore: real('trend_score'), // -1 to 1

    // Impact scoring
    impactScore: real('impact_score'), // 0-1, calculated from frequency, sentiment, user tier
    effortEstimate: text('effort_estimate').$type<EffortEstimate>(),

    // Related entities
    relatedFeedbackIds: jsonb('related_feedback_ids').$type<string[]>(),
    relatedTaskIds: jsonb('related_task_ids').$type<string[]>(),
    relatedMeetingIds: jsonb('related_meeting_ids').$type<string[]>(),

    // Source quotes for evidence
    sourceQuotes: jsonb('source_quotes').$type<
      Array<{
        text: string;
        feedbackId: string;
        sourceType: string;
      }>
    >(),

    // Embedding for semantic search
    embedding: vector('embedding'),

    organizationId: text('organization_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgTypeIdx: index('product_insights_org_type_idx').on(table.organizationId, table.insightType),
    impactScoreIdx: index('product_insights_impact_score_idx').on(table.impactScore),
    trendIdx: index('product_insights_trend_idx').on(table.trend),
    orgCreatedAtIdx: index('product_insights_org_created_at_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    frequencyIdx: index('product_insights_frequency_idx').on(table.frequency),
  }),
);

export const productInsightsRelations = relations(productInsights, ({ one }) => ({
  organization: one(organizations, {
    fields: [productInsights.organizationId],
    references: [organizations.id],
  }),
}));

// TypeScript types
export type ProductInsight = typeof productInsights.$inferSelect;
export type NewProductInsight = typeof productInsights.$inferInsert;
