CREATE TABLE IF NOT EXISTS "support_request_replies" (
	"id" text PRIMARY KEY NOT NULL,
	"support_request_id" text NOT NULL,
	"body" text NOT NULL,
	"sent_by" text NOT NULL,
	"resend_email_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "support_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'support_request_replies_support_request_id_support_requests_id_fk'
  ) THEN
    ALTER TABLE "support_request_replies"
      ADD CONSTRAINT "support_request_replies_support_request_id_support_requests_id_fk"
      FOREIGN KEY ("support_request_id") REFERENCES "public"."support_requests"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_request_replies_request_idx" ON "support_request_replies" USING btree ("support_request_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_requests_email_idx" ON "support_requests" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "support_requests_created_at_idx" ON "support_requests" USING btree ("created_at");