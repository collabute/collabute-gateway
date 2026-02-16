-- Migration: Add meeting summaries with AI processing
-- Description: Creates meeting_summaries table with pgvector support for semantic search

-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- Meeting summaries table
CREATE TABLE IF NOT EXISTS "meeting_summaries" (
  "id" TEXT PRIMARY KEY,
  "summary" TEXT NOT NULL,
  "cleaned_text" TEXT NOT NULL,
  "embedding" vector(768),
  "ai_model" TEXT NOT NULL,
  "embedding_model" TEXT,
  "processed_at" TIMESTAMP WITH TIME ZONE NOT NULL,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "transcription_id" TEXT NOT NULL UNIQUE REFERENCES "transcriptions" ("id") ON DELETE CASCADE
);

-- Indexes
CREATE INDEX IF NOT EXISTS "meeting_summaries_transcription_id_idx" ON "meeting_summaries" ("transcription_id");

-- IVFFlat index deferred: requires ~60MB maintenance_work_mem (Railway default 16MB).
-- Add manually when table has data: see docs/MANUAL_VECTOR_INDEX.md
