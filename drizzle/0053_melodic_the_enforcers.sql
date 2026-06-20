ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "primary_segment_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "segment_ids" jsonb;