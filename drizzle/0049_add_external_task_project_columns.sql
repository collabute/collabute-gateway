ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "project_id" text;
--> statement-breakpoint
ALTER TABLE "external_tasks" ADD COLUMN IF NOT EXISTS "project_name" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_tasks_org_project_idx" ON "external_tasks" USING btree ("organization_id","project_id");
