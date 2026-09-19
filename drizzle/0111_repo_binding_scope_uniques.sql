-- migration-doctor: allow-destructive
-- Keep the newest binding per unique scope before adding unique indexes.
DELETE FROM "repo_bindings"
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT
      "id",
      ROW_NUMBER() OVER (
        PARTITION BY
          "organization_id",
          CASE
            WHEN "linear_team_id" IS NOT NULL THEN 'linear:' || "linear_team_id"
            WHEN "jira_project_id" IS NOT NULL THEN 'jira:' || "jira_project_id"
            WHEN "folder_id" IS NOT NULL THEN 'folder:' || "folder_id"
            ELSE 'org'
          END
        ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC
      ) AS row_num
    FROM "repo_bindings"
  ) ranked
  WHERE row_num > 1
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'repo_bindings_single_scope_check'
  ) THEN
    ALTER TABLE "repo_bindings"
      ADD CONSTRAINT "repo_bindings_single_scope_check"
      CHECK (num_nonnulls("linear_team_id", "jira_project_id", "folder_id") <= 1);
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_default_uidx"
  ON "repo_bindings" ("organization_id")
  WHERE "linear_team_id" IS NULL
    AND "jira_project_id" IS NULL
    AND "folder_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_linear_team_uidx"
  ON "repo_bindings" ("organization_id", "linear_team_id")
  WHERE "linear_team_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_jira_project_uidx"
  ON "repo_bindings" ("organization_id", "jira_project_id")
  WHERE "jira_project_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repo_bindings_org_folder_uidx"
  ON "repo_bindings" ("organization_id", "folder_id")
  WHERE "folder_id" IS NOT NULL;
