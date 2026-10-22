-- DEBUG ONLY: inspect migration state when troubleshooting a failed migration at gateway startup.
-- NOT a deploy step. Migrations apply automatically when the gateway container starts (scripts/start.sh → scripts/migrate.ts)

SELECT tag, created_at
FROM drizzle.__drizzle_migrations
ORDER BY created_at;

SELECT column_name
FROM information_schema.columns
WHERE table_name = 'proactive_decks'
  AND column_name = 'project_task_cards';

SELECT column_name
FROM information_schema.columns
WHERE table_name = 'external_tasks'
  AND column_name IN ('project_id', 'project_name');
