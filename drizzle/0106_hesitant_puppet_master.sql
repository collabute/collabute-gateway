ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "stripe_price_id" text;--> statement-breakpoint
ALTER TABLE "organization_billing" ADD COLUMN IF NOT EXISTS "seat_quantity" integer;