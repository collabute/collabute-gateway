-- Migration: Drop embedding columns from meeting_summaries
-- Embeddings are stored in Neo4j only; Postgres storage was redundant.

ALTER TABLE "meeting_summaries" DROP COLUMN IF EXISTS "embedding";
ALTER TABLE "meeting_summaries" DROP COLUMN IF EXISTS "embedding_model";
