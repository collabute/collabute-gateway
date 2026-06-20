CREATE TABLE IF NOT EXISTS "home_chat_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "home_chat_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"preview" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'home_chat_messages_session_id_home_chat_sessions_id_fk'
  ) THEN
    ALTER TABLE "home_chat_messages"
      ADD CONSTRAINT "home_chat_messages_session_id_home_chat_sessions_id_fk"
      FOREIGN KEY ("session_id") REFERENCES "public"."home_chat_sessions"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "home_chat_messages_session_created_idx" ON "home_chat_messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "home_chat_messages_user_id_idx" ON "home_chat_messages" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "home_chat_sessions_user_updated_idx" ON "home_chat_sessions" USING btree ("user_id","updated_at");