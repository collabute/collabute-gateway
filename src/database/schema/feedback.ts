import { pgTable, text, timestamp, index, jsonb, customType, integer } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { createId } from './utils';
import { organizations, users } from './auth';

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

// Constants
export const EMBEDDING_DIMENSIONS = 1536;

// Types for feedback insights
export interface ExtractedPainPoint {
  text: string;
  severity: 'low' | 'medium' | 'high';
  confidence: number;
  context: string;
}

export interface ExtractedFeatureRequest {
  text: string;
  priority: 'low' | 'medium' | 'high';
  confidence: number;
  context: string;
  userImpact?: string;
}

export interface ExtractedUserQuote {
  text: string;
  sentiment: 'positive' | 'neutral' | 'negative';
  context: string;
  category?: string;
}

export interface ExtractedTheme {
  name: string;
  confidence: number;
  relatedTopics?: string[];
}

export interface ExtractedSentiment {
  overall: 'positive' | 'neutral' | 'negative';
  score: number;
}

export interface ExtractedInsights {
  painPoints: ExtractedPainPoint[];
  featureRequests: ExtractedFeatureRequest[];
  userQuotes: ExtractedUserQuote[];
  themes: ExtractedTheme[];
  sentiment: ExtractedSentiment;
}

// Feedback source types
export type FeedbackSourceType =
  | 'interview'
  | 'survey'
  | 'support_ticket'
  | 'canny'
  | 'uservoice'
  | 'intercom'
  | 'zendesk'
  | 'github'
  | 'typeform'
  | 'manual';

// Feedback processing status types
export type FeedbackProcessingStatus = 'pending' | 'processing' | 'completed' | 'failed';

// Feedback items table - stores user feedback, interviews, surveys, etc.
export const feedbackItems = pgTable(
  'feedback_items',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Source information
    sourceType: text('source_type').notNull().$type<FeedbackSourceType>(),
    sourceId: text('source_id'), // External ID from source system
    sourceUrl: text('source_url'), // Link back to original

    // Content
    title: text('title').notNull(),
    content: text('content').notNull(), // Full text content
    rawContent: text('raw_content'), // Original unprocessed content

    // File attachments
    fileUrls: jsonb('file_urls').$type<string[]>(), // S3 URLs for uploaded files
    fileTypes: jsonb('file_types').$type<string[]>(), // MIME types

    // Metadata
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedByUserId: text('submitted_by_user_id'), // If from internal user
    submittedByEmail: text('submitted_by_email'), // External user email
    submittedByName: text('submitted_by_name'), // External user name

    // External metadata (votes, etc.)
    voteCount: integer('vote_count'),
    externalMetadata: jsonb('external_metadata').$type<Record<string, unknown>>(),

    // Processing status
    processingStatus: text('processing_status')
      .notNull()
      .default('pending')
      .$type<FeedbackProcessingStatus>(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    processingError: text('processing_error'),

    // Extracted insights (populated by AI)
    extractedInsights: jsonb('extracted_insights').$type<ExtractedInsights>(),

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
    orgStatusIdx: index('feedback_items_org_status_idx').on(
      table.organizationId,
      table.processingStatus,
    ),
    sourceTypeIdx: index('feedback_items_source_type_idx').on(table.sourceType),
    submittedAtIdx: index('feedback_items_submitted_at_idx').on(table.submittedAt),
    orgCreatedAtIdx: index('feedback_items_org_created_at_idx').on(
      table.organizationId,
      table.createdAt,
    ),
    sourceIdIdx: index('feedback_items_source_id_idx').on(table.sourceId),
  }),
);

export const feedbackItemsRelations = relations(feedbackItems, ({ one }) => ({
  organization: one(organizations, {
    fields: [feedbackItems.organizationId],
    references: [organizations.id],
  }),
  submittedByUser: one(users, {
    fields: [feedbackItems.submittedByUserId],
    references: [users.id],
  }),
}));

// TypeScript types
export type FeedbackItem = typeof feedbackItems.$inferSelect;
export type NewFeedbackItem = typeof feedbackItems.$inferInsert;
