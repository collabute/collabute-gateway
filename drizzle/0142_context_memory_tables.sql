CREATE TABLE IF NOT EXISTS "company_brain_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"source_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"chunk_index" integer NOT NULL,
	"content" text NOT NULL,
	"embedding" vector(1536),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "company_brain_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"created_by" text NOT NULL,
	"title" text NOT NULL,
	"source_type" text NOT NULL,
	"source_ref" text,
	"meeting_id" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"content" text,
	"content_hash" text NOT NULL,
	"character_count" integer DEFAULT 0 NOT NULL,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"removed_by" text,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "context_blocker_signals" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"severity" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"source_type" text,
	"source_id" text,
	"detected_by" text,
	"evidence_snippet" text,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "context_decision_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"question" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"source_meeting_id" text,
	"source_decision_id" text,
	"requested_by_user_id" text,
	"requested_by_name" text,
	"requested_for_user_id" text,
	"requested_for_profile" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "context_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"decision_type" text DEFAULT 'unknown' NOT NULL,
	"confidence" real DEFAULT 0.5 NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"memory_tier" text DEFAULT 'long' NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"source_quote" text,
	"source_segment_id" text,
	"source_start_time" real,
	"source_end_time" real,
	"made_by_user_id" text,
	"agreed_by_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"topic_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"embedding" vector(1536),
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "context_suggestion_outcomes" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"suggestion_id" text NOT NULL,
	"suggestion_type" text,
	"suggestion_title" text,
	"action" text NOT NULL,
	"rule_id" text,
	"meeting_id" text,
	"title_modified" boolean DEFAULT false NOT NULL,
	"priority_modified" boolean DEFAULT false NOT NULL,
	"due_date_modified" boolean DEFAULT false NOT NULL,
	"assignee_modified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "document_chat_contexts" (
	"id" text PRIMARY KEY NOT NULL,
	"selected_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"automatic" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hub_document_sections" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"index" integer NOT NULL,
	"label" text NOT NULL,
	"content" text NOT NULL,
	"embedding" vector(1536)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hub_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"owner_name" text NOT NULL,
	"name" text NOT NULL,
	"media_type" text NOT NULL,
	"size" integer NOT NULL,
	"access" text DEFAULT 'private' NOT NULL,
	"available_to_ai" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'processing' NOT NULL,
	"origin" text DEFAULT 'hub' NOT NULL,
	"error" text,
	"warning" text,
	"storage_url" text,
	"lease" text,
	"lease_until" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memgraph_copy_markers" (
	"label" text PRIMARY KEY NOT NULL,
	"copied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "organization_contexts" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"terminology" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"common_topics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision_framework" text DEFAULT '' NOT NULL,
	"communication_preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"team_patterns" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"priority_bias" text DEFAULT 'neutral' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'company_brain_chunks_source_id_company_brain_sources_id_fk'
  ) THEN
    ALTER TABLE "company_brain_chunks"
      ADD CONSTRAINT "company_brain_chunks_source_id_company_brain_sources_id_fk"
      FOREIGN KEY ("source_id") REFERENCES "public"."company_brain_sources"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'hub_document_sections_document_id_hub_documents_id_fk'
  ) THEN
    ALTER TABLE "hub_document_sections"
      ADD CONSTRAINT "hub_document_sections_document_id_hub_documents_id_fk"
      FOREIGN KEY ("document_id") REFERENCES "public"."hub_documents"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "company_brain_chunks_source_idx" ON "company_brain_chunks" USING btree ("source_id","chunk_index");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "company_brain_chunks_org_idx" ON "company_brain_chunks" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "company_brain_sources_org_updated_idx" ON "company_brain_sources" USING btree ("organization_id","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "context_blocker_signals_org_status_idx" ON "context_blocker_signals" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "context_decision_requests_org_status_idx" ON "context_decision_requests" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "context_decisions_org_made_at_idx" ON "context_decisions" USING btree ("organization_id","made_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "context_decisions_org_source_idx" ON "context_decisions" USING btree ("organization_id","source_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "context_suggestion_outcomes_org_user_idx" ON "context_suggestion_outcomes" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hub_document_sections_document_idx" ON "hub_document_sections" USING btree ("document_id","index");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hub_documents_org_created_idx" ON "hub_documents" USING btree ("organization_id","created_at");