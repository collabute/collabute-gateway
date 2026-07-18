CREATE TABLE IF NOT EXISTS "billing_upgrade_request_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"notification_id" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'billing_upgrade_request_deliveries_request_id_billing_upgrade_requests_id_fk'
  ) THEN
    ALTER TABLE "billing_upgrade_request_deliveries"
      ADD CONSTRAINT "billing_upgrade_request_deliveries_request_id_billing_upgrade_requests_id_fk"
      FOREIGN KEY ("request_id") REFERENCES "public"."billing_upgrade_requests"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'billing_upgrade_request_deliveries_recipient_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "billing_upgrade_request_deliveries"
      ADD CONSTRAINT "billing_upgrade_request_deliveries_recipient_user_id_user_id_fk"
      FOREIGN KEY ("recipient_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "billing_upgrade_request_deliveries_request_recipient_uidx" ON "billing_upgrade_request_deliveries" USING btree ("request_id","recipient_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "billing_upgrade_request_deliveries_notification_uidx" ON "billing_upgrade_request_deliveries" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_upgrade_request_deliveries_request_status_idx" ON "billing_upgrade_request_deliveries" USING btree ("request_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_upgrade_request_deliveries_lease_idx" ON "billing_upgrade_request_deliveries" USING btree ("lease_expires_at");