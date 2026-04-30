CREATE TABLE IF NOT EXISTS "website_signup_records" (
  "id" text PRIMARY KEY,
  "email" text NOT NULL,
  "source" text NOT NULL,
  "detected_platform" text NOT NULL,
  "requested_platform" text NOT NULL,
  "page_url" text,
  "referrer" text,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "website_signup_records_email_uidx"
  ON "website_signup_records" ("email");
CREATE INDEX IF NOT EXISTS "website_signup_records_source_idx"
  ON "website_signup_records" ("source");
CREATE INDEX IF NOT EXISTS "website_signup_records_detected_platform_idx"
  ON "website_signup_records" ("detected_platform");
CREATE INDEX IF NOT EXISTS "website_signup_records_requested_platform_idx"
  ON "website_signup_records" ("requested_platform");
CREATE INDEX IF NOT EXISTS "website_signup_records_created_at_idx"
  ON "website_signup_records" ("created_at");
