CREATE TABLE IF NOT EXISTS "user_dictation_usage" (
	"user_id" text PRIMARY KEY NOT NULL,
	"words_used" integer DEFAULT 0 NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "answer" text;--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "answered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "answer_source" text;--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "delivered_via" text;--> statement-breakpoint
ALTER TABLE "meeting_prep_reports" ADD COLUMN IF NOT EXISTS "sources" jsonb;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_dictation_usage_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_dictation_usage"
      ADD CONSTRAINT "user_dictation_usage_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;