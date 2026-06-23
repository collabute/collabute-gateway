CREATE TABLE IF NOT EXISTS "meeting_detected_actions" (
	"id" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"transcription_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"intent" text NOT NULL,
	"kind" text NOT NULL,
	"routing" text DEFAULT 'DIRECT' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"confidence" real DEFAULT 0.8 NOT NULL,
	"span_segment_id" text,
	"span_start_time" real,
	"span_end_time" real,
	"span_quote" text DEFAULT '' NOT NULL,
	"overview_ref" text,
	"proposal" jsonb NOT NULL,
	"suggestion_id" text,
	"from_live_pass" boolean DEFAULT false NOT NULL,
	"ai_model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_detected_actions_meeting_id_idx" ON "meeting_detected_actions" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_detected_actions_organization_id_idx" ON "meeting_detected_actions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_detected_actions_status_idx" ON "meeting_detected_actions" USING btree ("status");