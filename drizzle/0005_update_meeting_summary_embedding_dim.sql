-- Migration: Remove embedding columns from meeting_summaries
-- Embeddings stored in Neo4j only; Postgres storage removed.
DROP INDEX IF EXISTS "meeting_summaries_embedding_idx";
ALTER TABLE "meeting_summaries" DROP COLUMN IF EXISTS "embedding";
ALTER TABLE "meeting_summaries" DROP COLUMN IF EXISTS "embedding_model";
