-- Create meeting_shares table (used by meeting-service share-link feature)
-- Gateway owns migrations; meeting-service expects this table to exist.
CREATE TABLE IF NOT EXISTS "meeting_shares" (
  "id" text PRIMARY KEY,
  "token" text NOT NULL UNIQUE,
  "access_mode" text NOT NULL DEFAULT 'public',
  "expires_at" timestamptz NOT NULL,
  "revoked_at" timestamptz,
  "shared_title" text,
  "shared_summary" text NOT NULL,
  "shared_participants" text,
  "shared_topics" text,
  "shared_meeting_date" timestamptz,
  "shared_duration" text,
  "shared_quality_score" text,
  "meeting_id" text NOT NULL REFERENCES "meetings" ("id") ON DELETE CASCADE,
  "organization_id" text NOT NULL,
  "created_by" text NOT NULL REFERENCES "user" ("id") ON DELETE RESTRICT,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "meeting_shares_token_idx" ON "meeting_shares" ("token");
CREATE INDEX IF NOT EXISTS "meeting_shares_meeting_id_idx" ON "meeting_shares" ("meeting_id");
CREATE INDEX IF NOT EXISTS "meeting_shares_organization_id_idx" ON "meeting_shares" ("organization_id");
CREATE INDEX IF NOT EXISTS "meeting_shares_expires_at_idx" ON "meeting_shares" ("expires_at");
