-- migration-doctor: allow-destructive
-- Keep the newest pending launch proposal per task before adding the unique index.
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
CREATE UNIQUE INDEX IF NOT EXISTS "agent_write_proposals_pending_implementation_task_uidx"
  ON "agent_write_proposals" ("organization_id", ("payload"->>'taskId'))
  WHERE "status" = 'pending'
    AND "provider" = 'coding_agent'
    AND "action_type" = 'launch_implementation';
