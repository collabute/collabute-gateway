-- Migration: Update meeting_summaries embedding dimension to 1536
-- Description: Rebuild pgvector column and index for 1536-dim embeddings

ALTER TABLE "meeting_summaries"
  ALTER COLUMN "embedding" TYPE vector(1536) USING NULL;

DROP INDEX IF EXISTS "meeting_summaries_embedding_idx";
CREATE INDEX IF NOT EXISTS "meeting_summaries_embedding_idx" ON "meeting_summaries"
  USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
