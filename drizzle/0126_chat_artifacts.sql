CREATE TABLE IF NOT EXISTS "chat_artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"conversation_id" text,
	"tool_call_id" text,
	"parent_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"mime_type" text NOT NULL,
	"file_key" text,
	"source_key" text,
	"size_bytes" integer,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_artifacts_user_created_idx" ON "chat_artifacts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_artifacts_conversation_id_idx" ON "chat_artifacts" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_artifacts_parent_id_idx" ON "chat_artifacts" USING btree ("parent_id");