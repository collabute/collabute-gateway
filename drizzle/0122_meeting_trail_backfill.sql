-- Meeting trail backfill: link tickets already created from meeting follow-ups
-- back to their meeting moment.
--
-- task-service never stored the created ticket on the suggestion. The only
-- record is the 'executed' audit entry, whose metadata.result.internalTaskId is
-- the external_tasks.id (older rows only carry externalTaskId, the provider id).
-- Idempotent: only fills rows that have no source yet, and never crosses orgs.

UPDATE "external_tasks" AS et
SET
  "source_meeting_id" = ts."source_meeting_id",
  "source_suggestion_id" = ts."id",
  "source_segment_id" = ts."source_segment_id",
  "source_start_time" = ts."source_start_time"
FROM "suggestion_audit_log" AS al
JOIN "task_suggestions" AS ts ON ts."id" = al."suggestion_id"
WHERE al."action" = 'executed'
  AND al."metadata" -> 'result' ->> 'success' = 'true'
  AND ts."source_meeting_id" IS NOT NULL
  AND ts."organization_id" = et."organization_id"
  AND et."source_meeting_id" IS NULL
  AND (
    et."id" = al."metadata" -> 'result' ->> 'internalTaskId'
    OR (
      et."connection_id" = ts."connection_id"
      AND et."external_id" = al."metadata" -> 'result' ->> 'externalTaskId'
    )
  );
