CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS "meeting_search_chunks" (
  "id" text PRIMARY KEY NOT NULL,
  "meeting_id" text NOT NULL REFERENCES "meetings" ("id") ON DELETE CASCADE,
  "organization_id" text NOT NULL REFERENCES "organizations" ("id") ON DELETE CASCADE,
  "transcription_id" text REFERENCES "transcriptions" ("id") ON DELETE CASCADE,
  "source" text NOT NULL,
  "text" text NOT NULL,
  "embedding" vector(1536),
  "embedding_model" text,
  "start_time" real,
  "end_time" real,
  "speaker_label" text,
  "search_vector" tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce("text", ''))) STORED,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "meeting_search_chunks_source_check"
    CHECK ("source" IN ('title', 'summary', 'topic', 'transcript'))
);

CREATE INDEX IF NOT EXISTS "meeting_search_chunks_organization_id_idx"
  ON "meeting_search_chunks" ("organization_id");

CREATE INDEX IF NOT EXISTS "meeting_search_chunks_meeting_id_idx"
  ON "meeting_search_chunks" ("meeting_id");

CREATE INDEX IF NOT EXISTS "meeting_search_chunks_source_idx"
  ON "meeting_search_chunks" ("source");

CREATE INDEX IF NOT EXISTS "meeting_search_chunks_search_vector_idx"
  ON "meeting_search_chunks" USING gin ("search_vector");

CREATE INDEX IF NOT EXISTS "meeting_search_chunks_embedding_idx"
  ON "meeting_search_chunks" USING hnsw ("embedding" vector_cosine_ops)
  WHERE "embedding" IS NOT NULL;
