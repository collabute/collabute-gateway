CREATE UNIQUE INDEX IF NOT EXISTS "agent_write_proposals_pending_implementation_task_uidx"
  ON "agent_write_proposals" ("organization_id", ("payload"->>'taskId'))
  WHERE "status" = 'pending'
    AND "provider" = 'coding_agent'
    AND "action_type" = 'launch_implementation';
