ALTER TABLE "task_suggestions" ADD COLUMN "last_modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN "last_modification_prompt" text;--> statement-breakpoint
ALTER TABLE "task_suggestions" ADD COLUMN "revision_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
