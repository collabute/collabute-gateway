ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "primary_segment_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "segment_ids" jsonb;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "source_segment_id" text;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "source_start_time" real;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "source_end_time" real;
