ALTER TABLE "meeting_capture_sessions" DROP CONSTRAINT "capture_sessions_source_check";--> statement-breakpoint
ALTER TABLE "meeting_capture_sessions" ADD CONSTRAINT "capture_sessions_source_check" CHECK ("meeting_capture_sessions"."source" in ('CALENDAR', 'MANUAL', 'BROWSER', 'POLICY', 'RETRY'));--> statement-breakpoint
