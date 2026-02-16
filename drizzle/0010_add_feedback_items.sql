-- Migration: Add feedback_items table with pgvector for semantic search
-- Description: Stores user feedback, interviews, surveys with AI-extracted insights and embeddings

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS "feedback_items" (
  "id" text PRIMARY KEY,
  "source_type" text NOT NULL,
  "source_id" text,
  "source_url" text,
  "title" text NOT NULL,
  "content" text NOT NULL,
  "raw_content" text,
  "file_urls" jsonb,
  "file_types" jsonb,
  "submitted_at" timestamp with time zone,
  "submitted_by_user_id" text REFERENCES "user" ("id") ON DELETE SET NULL,
  "submitted_by_email" text,
  "submitted_by_name" text,
  "vote_count" integer,
  "external_metadata" jsonb,
  "processing_status" text NOT NULL DEFAULT 'pending',
  "processed_at" timestamp with time zone,
  "processing_error" text,
  "extracted_insights" jsonb,
  "embedding" vector(1536),
  "organization_id" text NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "feedback_items_org_status_idx" ON "feedback_items" ("organization_id", "processing_status");
CREATE INDEX IF NOT EXISTS "feedback_items_source_type_idx" ON "feedback_items" ("source_type");
CREATE INDEX IF NOT EXISTS "feedback_items_submitted_at_idx" ON "feedback_items" ("submitted_at");
CREATE INDEX IF NOT EXISTS "feedback_items_org_created_at_idx" ON "feedback_items" ("organization_id", "created_at");
CREATE INDEX IF NOT EXISTS "feedback_items_source_id_idx" ON "feedback_items" ("source_id");

CREATE INDEX IF NOT EXISTS "feedback_items_embedding_idx" ON "feedback_items"
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
