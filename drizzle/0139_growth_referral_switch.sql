CREATE TABLE IF NOT EXISTS "flow_activation" (
	"user_id" text PRIMARY KEY NOT NULL,
	"words_total" integer DEFAULT 0 NOT NULL,
	"activated_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "obvee_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"source_id" text NOT NULL,
	"title" text NOT NULL,
	"ask" text,
	"body" text NOT NULL,
	"author_name" text,
	"views" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "switch_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"app" text NOT NULL,
	"plan" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"user_id" text,
	"comp_until" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN IF NOT EXISTS "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN IF NOT EXISTS "referrer_rewarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN IF NOT EXISTS "referred_rewarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN IF NOT EXISTS "referrer_gift_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN IF NOT EXISTS "referred_gift_seen_at" timestamp with time zone;--> statement-breakpoint
-- migration-doctor: allow-destructive (adds bounty_cents NOT NULL with DEFAULT 0, which Postgres fills as metadata, no rewrite or lock beyond the ALTER)
ALTER TABLE "affiliates" ADD COLUMN IF NOT EXISTS "bounty_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'flow_activation_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "flow_activation"
      ADD CONSTRAINT "flow_activation_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'obvee_shares_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "obvee_shares"
      ADD CONSTRAINT "obvee_shares_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'switch_requests_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "switch_requests"
      ADD CONSTRAINT "switch_requests_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "obvee_shares_user_source_idx" ON "obvee_shares" USING btree ("user_id","kind","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "switch_requests_email_idx" ON "switch_requests" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "switch_requests_status_idx" ON "switch_requests" USING btree ("status");