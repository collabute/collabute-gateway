CREATE TABLE IF NOT EXISTS "startup_grant_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"company" text NOT NULL,
	"site" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "startup_grant_applications_email_idx" ON "startup_grant_applications" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "startup_grant_applications_created_at_idx" ON "startup_grant_applications" USING btree ("created_at");