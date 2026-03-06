CREATE TABLE IF NOT EXISTS "meeting_internal_shares" (
  "id" text PRIMARY KEY,
  "meeting_id" text NOT NULL REFERENCES "meetings" ("id") ON DELETE CASCADE,
  "organization_id" text NOT NULL,
  "recipient_user_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "shared_by_user_id" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "scope" text NOT NULL,
  "revoked_at" timestamptz,
  "revoked_by_user_id" text REFERENCES "user" ("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "meeting_internal_shares_meeting_id_idx"
  ON "meeting_internal_shares" ("meeting_id");
CREATE INDEX IF NOT EXISTS "meeting_internal_shares_recipient_user_id_idx"
  ON "meeting_internal_shares" ("recipient_user_id");
CREATE INDEX IF NOT EXISTS "meeting_internal_shares_organization_id_idx"
  ON "meeting_internal_shares" ("organization_id");
CREATE INDEX IF NOT EXISTS "meeting_internal_shares_shared_by_user_id_idx"
  ON "meeting_internal_shares" ("shared_by_user_id");
CREATE INDEX IF NOT EXISTS "meeting_internal_shares_revoked_at_idx"
  ON "meeting_internal_shares" ("revoked_at");
