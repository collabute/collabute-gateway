CREATE TABLE IF NOT EXISTS "flow_daily_stats" (
	"user_id" text NOT NULL,
	"local_date" date NOT NULL,
	"app" text DEFAULT '' NOT NULL,
	"category" text DEFAULT '' NOT NULL,
	"platform" text DEFAULT 'desktop' NOT NULL,
	"words" integer DEFAULT 0 NOT NULL,
	"duration_ms" bigint DEFAULT 0 NOT NULL,
	"fixes" integer DEFAULT 0 NOT NULL,
	"takes" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_daily_stats_pk" PRIMARY KEY("user_id","local_date","app","category","platform")
);
--> statement-breakpoint
-- migration-doctor: allow-destructive (adds leaderboard_hidden NOT NULL with DEFAULT false, which Postgres fills as metadata, no rewrite or lock beyond the ALTER)
ALTER TABLE "flow_activation" ADD COLUMN IF NOT EXISTS "leaderboard_hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'flow_daily_stats_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "flow_daily_stats"
      ADD CONSTRAINT "flow_daily_stats_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "flow_daily_stats_local_date_idx" ON "flow_daily_stats" USING btree ("local_date");