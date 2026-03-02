CREATE TABLE IF NOT EXISTS "slack_proactive_markers" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL,
  "proactive_type" text NOT NULL,
  "context_id" text NOT NULL,
  "recipient_id" text NOT NULL,
  "last_triggered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "slack_proactive_markers_unique"
  ON "slack_proactive_markers" ("organization_id", "proactive_type", "context_id", "recipient_id");

CREATE INDEX IF NOT EXISTS "slack_proactive_markers_expires_idx"
  ON "slack_proactive_markers" ("expires_at");

CREATE TABLE IF NOT EXISTS "slack_proactive_followups" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL,
  "origin_suggestion_id" text NOT NULL,
  "origin_message_id" text NOT NULL,
  "origin_channel_id" text NOT NULL,
  "origin_message_ts" text NOT NULL,
  "recipient_id" text NOT NULL,
  "recipient_type" text NOT NULL,
  "has_reply" boolean DEFAULT false NOT NULL,
  "last_checked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "follow_up_generated_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "slack_proactive_followups_origin_unique"
  ON "slack_proactive_followups" ("organization_id", "origin_message_id");

CREATE INDEX IF NOT EXISTS "slack_proactive_followups_reply_idx"
  ON "slack_proactive_followups" ("organization_id", "has_reply", "last_checked_at");
