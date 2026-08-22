-- One implementation run per launch_implementation proposal.
-- Keep the newest row, preferring one that already has a vendor run id.
DELETE FROM "implementation_runs" AS older
WHERE older."id" IN (
  SELECT ranked."id"
  FROM (
    SELECT
      "id",
      ROW_NUMBER() OVER (
        PARTITION BY "proposal_id"
        ORDER BY
          ("external_run_id" IS NOT NULL) DESC,
          "created_at" DESC,
          "id" DESC
      ) AS rn
    FROM "implementation_runs"
  ) AS ranked
  WHERE ranked.rn > 1
);--> statement-breakpoint
DROP INDEX IF EXISTS "implementation_runs_proposal_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "implementation_runs_proposal_id_uidx" ON "implementation_runs" USING btree ("proposal_id");
