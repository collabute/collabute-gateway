CREATE TABLE IF NOT EXISTS "meeting_capture_disclosures" (
	"id" text PRIMARY KEY NOT NULL,
	"surface" "MeetingCaptureSurface" NOT NULL,
	"version" text NOT NULL,
	"sha256" text NOT NULL,
	"document_url" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_disclosures_version_check" CHECK ("meeting_capture_disclosures"."version" = btrim("meeting_capture_disclosures"."version") and length("meeting_capture_disclosures"."version") between 1 and 100),
	CONSTRAINT "capture_disclosures_hash_check" CHECK ("meeting_capture_disclosures"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_disclosures_document_url_check" CHECK ("meeting_capture_disclosures"."document_url" ~ '^https://' and length("meeting_capture_disclosures"."document_url") <= 2048),
	CONSTRAINT "capture_disclosures_lifecycle_check" CHECK (("meeting_capture_disclosures"."expires_at" is null or "meeting_capture_disclosures"."expires_at" > "meeting_capture_disclosures"."published_at") and ("meeting_capture_disclosures"."revoked_at" is null or "meeting_capture_disclosures"."revoked_at" >= "meeting_capture_disclosures"."published_at"))
);
--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "disclosure_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "surface" "MeetingCaptureSurface";--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "accepted_client_session_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_capture_consent_receipts" ADD COLUMN IF NOT EXISTS "revoked_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_disclosures_surface_version_uidx" ON "meeting_capture_disclosures" USING btree ("surface","version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_disclosures_active_lookup_idx" ON "meeting_capture_disclosures" USING btree ("surface","published_at","expires_at","revoked_at");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_consents_disclosure_fk'
  ) THEN
    ALTER TABLE "meeting_capture_consent_receipts"
      ADD CONSTRAINT "capture_consents_disclosure_fk"
      FOREIGN KEY ("disclosure_id") REFERENCES "public"."meeting_capture_disclosures"("id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_consents_active_user_surface_idx" ON "meeting_capture_consent_receipts" USING btree ("organization_id","user_id","surface","expires_at","revoked_at");--> statement-breakpoint
-- No legacy client-authored disclosure can remain usable after the server-owned
-- registry is introduced. Preserve its audit row but explicitly revoke it.
UPDATE "meeting_capture_consent_receipts"
SET
  "action" = CASE
    WHEN "action" = 'GRANTED' AND "disclosure_id" IS NULL THEN 'REVOKED'::"MeetingCaptureConsentAction"
    ELSE "action"
  END,
  "revoked_at" = COALESCE("revoked_at", now())
WHERE "action" = 'REVOKED'
   OR ("action" = 'GRANTED' AND "disclosure_id" IS NULL);--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'capture_consents_receipt_lifecycle_check'
  ) THEN
    ALTER TABLE "meeting_capture_consent_receipts"
      ADD CONSTRAINT "capture_consents_receipt_lifecycle_check"
      CHECK (("action" = 'GRANTED' and "disclosure_id" is not null and "surface" is not null and "accepted_client_session_id" is not null and "accepted_at" is not null and "expires_at" is not null and "expires_at" > "accepted_at" and ("revoked_at" is null or "revoked_at" >= "accepted_at")) or ("action" = 'REVOKED' and "revoked_at" is not null));
  END IF;
END $$;
