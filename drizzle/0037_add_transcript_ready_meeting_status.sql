DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'MeetingStatus'
      AND e.enumlabel = 'TRANSCRIPT_READY'
  ) THEN
    ALTER TYPE "public"."MeetingStatus" ADD VALUE 'TRANSCRIPT_READY' BEFORE 'COMPLETED';
  END IF;
END $$;
