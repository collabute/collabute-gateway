-- migration-doctor: allow-destructive
-- Idempotent cleanup for environments that already applied 0111/0112
-- before duplicate rows were removed. Unique indexes stay IF NOT EXISTS.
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
DELETE FROM "agent_write_proposals"
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT
      "id",
      ROW_NUMBER() OVER (
        PARTITION BY "organization_id", ("payload"->>'taskId')
        ORDER BY "created_at" DESC, "id" DESC
      ) AS row_num
    FROM "agent_write_proposals"
    WHERE "status" = 'pending'
      AND "provider" = 'coding_agent'
      AND "action_type" = 'launch_implementation'
      AND ("payload"->>'taskId') IS NOT NULL
  ) ranked
  WHERE row_num > 1
);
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
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agent_write_proposals_pending_implementation_task_uidx"
  ON "agent_write_proposals" ("organization_id", ("payload"->>'taskId'))
  WHERE "status" = 'pending'
    AND "provider" = 'coding_agent'
    AND "action_type" = 'launch_implementation';
