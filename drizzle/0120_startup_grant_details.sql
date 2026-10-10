ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "role" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "team_size" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "stage" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "backer" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "use_case" text;--> statement-breakpoint
ALTER TABLE "startup_grant_applications" ADD COLUMN IF NOT EXISTS "source" text;