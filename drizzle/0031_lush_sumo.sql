ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "current_tier" text DEFAULT 'free' NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "billing_interval" text;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "pending_tier" text;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "pending_interval" text;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "pending_effective_at" timestamp with time zone;