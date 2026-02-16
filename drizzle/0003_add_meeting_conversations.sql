-- Add meeting_conversations table to store Q&A chat history
CREATE TABLE IF NOT EXISTS "meeting_conversations" (
  "id" text PRIMARY KEY NOT NULL,
  "meeting_id" text NOT NULL,
  "user_id" text NOT NULL,
  "role" text NOT NULL,
  "content" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "meeting_conversations_meeting_id_idx" ON "meeting_conversations" USING btree ("meeting_id");
CREATE INDEX IF NOT EXISTS "meeting_conversations_user_id_idx" ON "meeting_conversations" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "meeting_conversations_meeting_user_idx" ON "meeting_conversations" USING btree ("meeting_id", "user_id");
