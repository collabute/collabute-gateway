-- Migration: Add folders feature
-- Description: Creates folders table and junction tables for organizing meetings, tasks, and calendar events

-- Folders table
CREATE TABLE IF NOT EXISTS "folders" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "color" TEXT NOT NULL DEFAULT '#3B82F6',
  "icon" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "user_id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Indexes for folders
CREATE INDEX IF NOT EXISTS "folders_user_id_idx" ON "folders" ("user_id");
CREATE INDEX IF NOT EXISTS "folders_organization_id_idx" ON "folders" ("organization_id");
CREATE INDEX IF NOT EXISTS "folders_user_sort_order_idx" ON "folders" ("user_id", "sort_order");
CREATE UNIQUE INDEX IF NOT EXISTS "folders_user_name_unique" ON "folders" ("user_id", "name");

-- Junction table: folders <-> meetings
CREATE TABLE IF NOT EXISTS "folder_meetings" (
  "id" TEXT PRIMARY KEY,
  "folder_id" TEXT NOT NULL REFERENCES "folders" ("id") ON DELETE CASCADE,
  "meeting_id" TEXT NOT NULL REFERENCES "meetings" ("id") ON DELETE CASCADE,
  "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "folder_meetings_folder_id_idx" ON "folder_meetings" ("folder_id");
CREATE INDEX IF NOT EXISTS "folder_meetings_meeting_id_idx" ON "folder_meetings" ("meeting_id");
CREATE UNIQUE INDEX IF NOT EXISTS "folder_meetings_unique" ON "folder_meetings" ("folder_id", "meeting_id");

-- Junction table: folders <-> tasks
CREATE TABLE IF NOT EXISTS "folder_tasks" (
  "id" TEXT PRIMARY KEY,
  "folder_id" TEXT NOT NULL REFERENCES "folders" ("id") ON DELETE CASCADE,
  "task_id" TEXT NOT NULL REFERENCES "tasks" ("id") ON DELETE CASCADE,
  "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "folder_tasks_folder_id_idx" ON "folder_tasks" ("folder_id");
CREATE INDEX IF NOT EXISTS "folder_tasks_task_id_idx" ON "folder_tasks" ("task_id");
CREATE UNIQUE INDEX IF NOT EXISTS "folder_tasks_unique" ON "folder_tasks" ("folder_id", "task_id");

-- Junction table: folders <-> calendar_events
CREATE TABLE IF NOT EXISTS "folder_calendar_events" (
  "id" TEXT PRIMARY KEY,
  "folder_id" TEXT NOT NULL REFERENCES "folders" ("id") ON DELETE CASCADE,
  "calendar_event_id" TEXT NOT NULL REFERENCES "calendar_events" ("id") ON DELETE CASCADE,
  "added_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "folder_calendar_events_folder_id_idx" ON "folder_calendar_events" ("folder_id");
CREATE INDEX IF NOT EXISTS "folder_calendar_events_event_id_idx" ON "folder_calendar_events" ("calendar_event_id");
CREATE UNIQUE INDEX IF NOT EXISTS "folder_calendar_events_unique" ON "folder_calendar_events" ("folder_id", "calendar_event_id");
