CREATE TABLE IF NOT EXISTS "early_bird_signups" (
  "id" text PRIMARY KEY,
  "email" text NOT NULL,
  "requested_platform" text NOT NULL,
  "detected_platform" text NOT NULL,
  "source" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS "early_bird_signups_email_uidx"
  ON "early_bird_signups" ("email");
CREATE INDEX IF NOT EXISTS "early_bird_signups_requested_platform_idx"
  ON "early_bird_signups" ("requested_platform");
CREATE INDEX IF NOT EXISTS "early_bird_signups_detected_platform_idx"
  ON "early_bird_signups" ("detected_platform");
CREATE INDEX IF NOT EXISTS "early_bird_signups_source_idx"
  ON "early_bird_signups" ("source");
CREATE INDEX IF NOT EXISTS "early_bird_signups_created_at_idx"
  ON "early_bird_signups" ("created_at");
