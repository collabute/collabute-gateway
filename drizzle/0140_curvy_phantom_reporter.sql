ALTER TABLE "switch_requests" ADD COLUMN IF NOT EXISTS "receipt_storage_url" text;--> statement-breakpoint
ALTER TABLE "switch_requests" ADD COLUMN IF NOT EXISTS "receipt_name" text;--> statement-breakpoint
ALTER TABLE "switch_requests" ADD COLUMN IF NOT EXISTS "receipt_mime_type" text;--> statement-breakpoint
ALTER TABLE "switch_requests" ADD COLUMN IF NOT EXISTS "receipt_size" integer;