ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "last_modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "last_modification_prompt" text;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN IF NOT EXISTS "revision_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
