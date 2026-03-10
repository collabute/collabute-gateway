DO $$
DECLARE
 canonical_transcription_id text;
BEGIN
 IF NOT EXISTS (
  SELECT 1
  FROM pg_constraint
  WHERE conname = 'meetings_organization_external_id_unique'
 ) THEN
  CREATE TEMP TABLE meeting_dedup_map ON COMMIT DROP AS
  WITH ranked_meetings AS (
   SELECT
    m.id,
    FIRST_VALUE(m.id) OVER (
     PARTITION BY m.organization_id, m.external_id
     ORDER BY
      CASE WHEN EXISTS (
       SELECT 1
       FROM transcriptions t
       WHERE t.meeting_id = m.id
      ) THEN 1 ELSE 0 END DESC,
      (
       SELECT COUNT(*)
       FROM audio_chunks ac
       WHERE ac.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM meeting_participants mp
       WHERE mp.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM meeting_conversations mc
       WHERE mc.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM tasks tk
       WHERE tk.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM folder_meetings fm
       WHERE fm.meeting_id = m.id
      ) DESC,
      m.created_at ASC,
      m.id ASC
    ) AS canonical_id,
    ROW_NUMBER() OVER (
     PARTITION BY m.organization_id, m.external_id
     ORDER BY
      CASE WHEN EXISTS (
       SELECT 1
       FROM transcriptions t
       WHERE t.meeting_id = m.id
      ) THEN 1 ELSE 0 END DESC,
      (
       SELECT COUNT(*)
       FROM audio_chunks ac
       WHERE ac.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM meeting_participants mp
       WHERE mp.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM meeting_conversations mc
       WHERE mc.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM tasks tk
       WHERE tk.meeting_id = m.id
      ) +
      (
       SELECT COUNT(*)
       FROM folder_meetings fm
       WHERE fm.meeting_id = m.id
      ) DESC,
      m.created_at ASC,
      m.id ASC
    ) AS rank_in_group
   FROM meetings m
   WHERE m.external_id IS NOT NULL
  )
  SELECT
   id AS duplicate_meeting_id,
   canonical_id
  FROM ranked_meetings
  WHERE rank_in_group > 1;

  IF EXISTS (SELECT 1 FROM meeting_dedup_map) THEN
   DELETE FROM folder_meetings fm
   USING meeting_dedup_map dm, folder_meetings canonical_fm
   WHERE fm.meeting_id = dm.duplicate_meeting_id
    AND canonical_fm.meeting_id = dm.canonical_id
    AND canonical_fm.folder_id = fm.folder_id;

   UPDATE folder_meetings fm
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE fm.meeting_id = dm.duplicate_meeting_id;

   DELETE FROM meeting_participants mp
   USING meeting_dedup_map dm, meeting_participants canonical_mp
   WHERE mp.meeting_id = dm.duplicate_meeting_id
    AND mp.email IS NOT NULL
    AND canonical_mp.meeting_id = dm.canonical_id
    AND canonical_mp.email = mp.email;

   UPDATE meeting_participants mp
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE mp.meeting_id = dm.duplicate_meeting_id;

   DELETE FROM audio_chunks ac
   USING meeting_dedup_map dm, audio_chunks canonical_ac
   WHERE ac.meeting_id = dm.duplicate_meeting_id
    AND canonical_ac.meeting_id = dm.canonical_id
    AND canonical_ac.sequence_number = ac.sequence_number;

   UPDATE audio_chunks ac
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE ac.meeting_id = dm.duplicate_meeting_id;

   UPDATE meeting_conversations mc
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE mc.meeting_id = dm.duplicate_meeting_id;

   UPDATE tasks tk
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE tk.meeting_id = dm.duplicate_meeting_id;

   UPDATE task_suggestions ts
   SET source_meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE ts.source_meeting_id = dm.duplicate_meeting_id;

   UPDATE meeting_internal_shares mis
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE mis.meeting_id = dm.duplicate_meeting_id;

   UPDATE slack_message_threads smt
   SET meeting_id = dm.canonical_id
   FROM meeting_dedup_map dm
   WHERE smt.meeting_id = dm.duplicate_meeting_id;

   FOR canonical_transcription_id IN
    SELECT DISTINCT dm.canonical_id
    FROM meeting_dedup_map dm
   LOOP
    UPDATE transcriptions duplicate_t
    SET meeting_id = canonical_transcription_id
    FROM meeting_dedup_map dm
    WHERE dm.canonical_id = canonical_transcription_id
     AND duplicate_t.meeting_id = dm.duplicate_meeting_id
     AND NOT EXISTS (
      SELECT 1
      FROM transcriptions canonical_t
      WHERE canonical_t.meeting_id = canonical_transcription_id
     );

    IF EXISTS (
     SELECT 1
     FROM transcriptions canonical_t
     WHERE canonical_t.meeting_id = canonical_transcription_id
    ) THEN
     UPDATE transcription_segments tsg
     SET transcription_id = canonical_t.id
     FROM transcriptions duplicate_t
     JOIN meeting_dedup_map dm
      ON dm.duplicate_meeting_id = duplicate_t.meeting_id
     JOIN transcriptions canonical_t
      ON canonical_t.meeting_id = dm.canonical_id
     WHERE dm.canonical_id = canonical_transcription_id
      AND tsg.transcription_id = duplicate_t.id
      AND duplicate_t.id <> canonical_t.id;

     UPDATE meeting_summaries ms
     SET transcription_id = canonical_t.id
     FROM transcriptions duplicate_t
     JOIN meeting_dedup_map dm
      ON dm.duplicate_meeting_id = duplicate_t.meeting_id
     JOIN transcriptions canonical_t
      ON canonical_t.meeting_id = dm.canonical_id
     WHERE dm.canonical_id = canonical_transcription_id
      AND ms.transcription_id = duplicate_t.id
      AND duplicate_t.id <> canonical_t.id
      AND NOT EXISTS (
       SELECT 1
       FROM meeting_summaries canonical_ms
       WHERE canonical_ms.transcription_id = canonical_t.id
      );

     DELETE FROM meeting_summaries ms
     USING transcriptions duplicate_t, meeting_dedup_map dm, transcriptions canonical_t
     WHERE dm.canonical_id = canonical_transcription_id
      AND duplicate_t.meeting_id = dm.duplicate_meeting_id
      AND canonical_t.meeting_id = dm.canonical_id
      AND ms.transcription_id = duplicate_t.id
      AND duplicate_t.id <> canonical_t.id
      AND EXISTS (
       SELECT 1
       FROM meeting_summaries canonical_ms
       WHERE canonical_ms.transcription_id = canonical_t.id
      );

     DELETE FROM transcriptions duplicate_t
     USING meeting_dedup_map dm, transcriptions canonical_t
     WHERE dm.canonical_id = canonical_transcription_id
      AND duplicate_t.meeting_id = dm.duplicate_meeting_id
      AND canonical_t.meeting_id = dm.canonical_id
      AND duplicate_t.id <> canonical_t.id;
    END IF;
   END LOOP;

   DELETE FROM meetings m
   USING meeting_dedup_map dm
   WHERE m.id = dm.duplicate_meeting_id;
  END IF;

  ALTER TABLE "meetings"
  ADD CONSTRAINT "meetings_organization_external_id_unique"
  UNIQUE("organization_id","external_id");
 END IF;
END
$$;
