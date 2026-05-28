-- migration-doctor: allow-destructive
ALTER TABLE "proactive_decks" ADD COLUMN IF NOT EXISTS "project_task_cards" jsonb DEFAULT '[]'::jsonb NOT NULL;
