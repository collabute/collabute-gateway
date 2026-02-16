import { pgTable, text, timestamp, index, jsonb, integer, real } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { organizations, users } from './auth';

// Recommendation types
export type RecommendationType = 'feature' | 'improvement' | 'fix' | 'integration';

// Recommendation priority
export type RecommendationPriority = 'critical' | 'high' | 'medium' | 'low';

// Recommendation status
export type RecommendationStatus =
  | 'suggested'
  | 'approved'
  | 'in_progress'
  | 'completed'
  | 'rejected';

// Effort estimate
export type RecommendationEffort = 'small' | 'medium' | 'large' | 'xlarge';

// Dependency type
export interface RecommendationDependency {
  recommendationId: string;
  type: 'blocks' | 'enables';
}

// User quote for evidence
export interface SupportingQuote {
  text: string;
  source: string;
  feedbackId?: string;
}

// Build recommendations table - AI-generated recommendations for what to build
export const buildRecommendations = pgTable(
  'build_recommendations',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Recommendation content
    title: text('title').notNull(),
    description: text('description').notNull(),
    rationale: text('rationale'), // Why this should be built

    // Scoring
    demandScore: real('demand_score').notNull(), // 0-1, based on feedback frequency
    impactScore: real('impact_score').notNull(), // 0-1, based on user impact
    effortScore: real('effort_score').notNull(), // 0-1, effort estimate (inverted - higher = easier)
    strategicScore: real('strategic_score'), // 0-1, alignment with product strategy
    overallScore: real('overall_score').notNull(), // Weighted composite score

    // Recommendation metadata
    recommendationType: text('recommendation_type').notNull().$type<RecommendationType>(),
    priority: text('priority').notNull().$type<RecommendationPriority>(),
    effortEstimate: text('effort_estimate').$type<RecommendationEffort>(),

    // Supporting evidence
    supportingFeedbackIds: jsonb('supporting_feedback_ids').$type<string[]>(),
    supportingInsightIds: jsonb('supporting_insight_ids').$type<string[]>(),
    userQuotes: jsonb('user_quotes').$type<SupportingQuote[]>(),
    voteCount: integer('vote_count').default(0), // From Canny/UserVoice

    // Dependencies
    dependencies: jsonb('dependencies').$type<RecommendationDependency[]>(),
    prerequisites: jsonb('prerequisites').$type<string[]>(),

    // Execution tracking
    status: text('status').notNull().default('suggested').$type<RecommendationStatus>(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedByUserId: text('approved_by_user_id'),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    rejectedByUserId: text('rejected_by_user_id'),
    rejectionReason: text('rejection_reason'),
    relatedTaskId: text('related_task_id'), // If converted to task
    relatedSuggestionId: text('related_suggestion_id'), // Link to task suggestion

    // Roadmap placement
    roadmapQuarter: text('roadmap_quarter'), // 'Q1 2026', etc.
    roadmapSprint: text('roadmap_sprint'),

    // Generation metadata
    generatedAt: timestamp('generated_at', { withTimezone: true }),
    generationBatchId: text('generation_batch_id'), // Group recommendations from same generation run

    organizationId: text('organization_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    orgStatusIdx: index('build_recommendations_org_status_idx').on(
      table.organizationId,
      table.status,
    ),
    overallScoreIdx: index('build_recommendations_overall_score_idx').on(table.overallScore),
    priorityIdx: index('build_recommendations_priority_idx').on(table.priority),
    orgCreatedAtIdx: index('build_recommendations_org_created_at_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    statusIdx: index('build_recommendations_status_idx').on(table.status),
    generationBatchIdx: index('build_recommendations_generation_batch_idx').on(
      table.generationBatchId,
    ),
  }),
);

export const buildRecommendationsRelations = relations(buildRecommendations, ({ one }) => ({
  organization: one(organizations, {
    fields: [buildRecommendations.organizationId],
    references: [organizations.id],
  }),
  approvedByUser: one(users, {
    fields: [buildRecommendations.approvedByUserId],
    references: [users.id],
    relationName: 'approver',
  }),
  rejectedByUser: one(users, {
    fields: [buildRecommendations.rejectedByUserId],
    references: [users.id],
    relationName: 'rejecter',
  }),
}));

// TypeScript types
export type BuildRecommendation = typeof buildRecommendations.$inferSelect;
export type NewBuildRecommendation = typeof buildRecommendations.$inferInsert;
