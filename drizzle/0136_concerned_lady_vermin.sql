CREATE TABLE IF NOT EXISTS "user_memories" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"type" text NOT NULL,
	"body" text NOT NULL,
	"source" text NOT NULL,
	"confidence" real DEFAULT 1 NOT NULL,
	"content_fingerprint" text NOT NULL,
	"conversation_id" text,
	"legacy_memgraph_id" text,
	"expires_at" timestamp with time zone,
	"last_referenced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_memory_legacy_tombstones" (
	"legacy_memgraph_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"reason" text NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_memories_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_memories"
      ADD CONSTRAINT "user_memories_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_memory_legacy_tombstones_user_id_user_id_fk'
  ) THEN
    ALTER TABLE "user_memory_legacy_tombstones"
      ADD CONSTRAINT "user_memory_legacy_tombstones_user_id_user_id_fk"
      FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_memories_user_name_uidx" ON "user_memories" USING btree ("user_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_memories_legacy_memgraph_id_uidx" ON "user_memories" USING btree ("legacy_memgraph_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_memories_user_updated_idx" ON "user_memories" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_memories_user_type_idx" ON "user_memories" USING btree ("user_id","type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_memories_user_fingerprint_idx" ON "user_memories" USING btree ("user_id","content_fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_memories_user_conversation_idx" ON "user_memories" USING btree ("user_id","conversation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_memory_legacy_tombstones_user_idx" ON "user_memory_legacy_tombstones" USING btree ("user_id");