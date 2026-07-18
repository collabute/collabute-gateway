DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureAttributionSource" AS ENUM('RECALL_IDENTIFICATION', 'PROVIDER_PARTICIPANT_ID', 'CALENDAR_EXACT', 'USER_OVERRIDE', 'SPEAKER_CLUSTER', 'UNKNOWN', 'NONE'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureParticipantEmailSource" AS ENUM('RECALL_IDENTIFICATION', 'CALENDAR_EXACT', 'USER_OVERRIDE', 'NONE'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureParticipantEventType" AS ENUM('JOIN', 'LEAVE', 'UPDATE'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureTranscriptRevisionStatus" AS ENUM('PENDING', 'DOWNLOADED', 'PARSED', 'CANONICAL', 'SUPERSEDED', 'FAILED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transcription_segment_attribution_corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"capture_session_id" text NOT NULL,
	"capture_attempt_id" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"segment_id" text NOT NULL,
	"actor_user_id_snapshot" text NOT NULL,
	"actor_membership_id_snapshot" text NOT NULL,
	"expected_version" integer NOT NULL,
	"resulting_version" integer NOT NULL,
	"before_participant_id" text,
	"after_participant_id" text NOT NULL,
	"before_source" "MeetingCaptureAttributionSource",
	"after_source" "MeetingCaptureAttributionSource" NOT NULL,
	"before_confidence" real,
	"after_confidence" real NOT NULL,
	"reason" text NOT NULL,
	"corrected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "segment_attribution_corrections_version_check" CHECK ("transcription_segment_attribution_corrections"."expected_version" > 0 and "transcription_segment_attribution_corrections"."resulting_version" = "transcription_segment_attribution_corrections"."expected_version" + 1),
	CONSTRAINT "segment_attribution_corrections_attribution_check" CHECK ("transcription_segment_attribution_corrections"."after_source" in ('CALENDAR_EXACT', 'USER_OVERRIDE', 'UNKNOWN') and "transcription_segment_attribution_corrections"."after_confidence" between 0 and 1 and (("transcription_segment_attribution_corrections"."before_participant_id" is null and "transcription_segment_attribution_corrections"."before_source" is null and "transcription_segment_attribution_corrections"."before_confidence" is null) or ("transcription_segment_attribution_corrections"."before_participant_id" is not null and "transcription_segment_attribution_corrections"."before_source" is not null and "transcription_segment_attribution_corrections"."before_confidence" is not null and "transcription_segment_attribution_corrections"."before_confidence" between 0 and 1))),
	CONSTRAINT "segment_attribution_corrections_actor_reason_check" CHECK (length(trim("transcription_segment_attribution_corrections"."actor_user_id_snapshot")) between 1 and 200 and length(trim("transcription_segment_attribution_corrections"."actor_membership_id_snapshot")) between 1 and 200 and length(trim("transcription_segment_attribution_corrections"."reason")) between 3 and 500 and "transcription_segment_attribution_corrections"."reason" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_participant_corrections" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"participant_id" text NOT NULL,
	"actor_user_id_snapshot" text NOT NULL,
	"actor_membership_id_snapshot" text NOT NULL,
	"expected_version" integer NOT NULL,
	"resulting_version" integer NOT NULL,
	"before_identity_fingerprint_sha256" text NOT NULL,
	"after_identity_fingerprint_sha256" text NOT NULL,
	"before_email_hmac_sha256" text,
	"after_email_hmac_sha256" text,
	"before_matched_user_id" text,
	"after_matched_user_id" text,
	"before_matched_membership_id" text,
	"after_matched_membership_id" text,
	"before_email_source" "MeetingCaptureParticipantEmailSource" NOT NULL,
	"after_email_source" "MeetingCaptureParticipantEmailSource" NOT NULL,
	"before_email_confidence" real,
	"after_email_confidence" real,
	"before_email_verified_at" timestamp with time zone,
	"after_email_verified_at" timestamp with time zone,
	"before_email_match_evidence_sha256" text,
	"after_email_match_evidence_sha256" text,
	"attribution_source" "MeetingCaptureAttributionSource" NOT NULL,
	"reason" text NOT NULL,
	"corrected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_participant_corrections_version_check" CHECK ("meeting_capture_participant_corrections"."expected_version" > 0 and "meeting_capture_participant_corrections"."resulting_version" = "meeting_capture_participant_corrections"."expected_version" + 1),
	CONSTRAINT "capture_participant_corrections_hash_check" CHECK ("meeting_capture_participant_corrections"."before_identity_fingerprint_sha256" ~ '^[0-9a-f]{64}$' and "meeting_capture_participant_corrections"."after_identity_fingerprint_sha256" ~ '^[0-9a-f]{64}$' and ("meeting_capture_participant_corrections"."before_email_hmac_sha256" is null or "meeting_capture_participant_corrections"."before_email_hmac_sha256" ~ '^[0-9a-f]{64}$') and ("meeting_capture_participant_corrections"."after_email_hmac_sha256" is null or "meeting_capture_participant_corrections"."after_email_hmac_sha256" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "capture_participant_corrections_email_evidence_check" CHECK (("meeting_capture_participant_corrections"."before_email_hmac_sha256" is null or "meeting_capture_participant_corrections"."before_email_hmac_sha256" ~ '^[0-9a-f]{64}$') and ("meeting_capture_participant_corrections"."after_email_hmac_sha256" is null or "meeting_capture_participant_corrections"."after_email_hmac_sha256" ~ '^[0-9a-f]{64}$') and ("meeting_capture_participant_corrections"."before_email_match_evidence_sha256" is null or "meeting_capture_participant_corrections"."before_email_match_evidence_sha256" ~ '^[0-9a-f]{64}$') and ("meeting_capture_participant_corrections"."after_email_match_evidence_sha256" is null or "meeting_capture_participant_corrections"."after_email_match_evidence_sha256" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "capture_participant_corrections_actor_reason_check" CHECK (length(trim("meeting_capture_participant_corrections"."actor_user_id_snapshot")) between 1 and 200 and length(trim("meeting_capture_participant_corrections"."actor_membership_id_snapshot")) between 1 and 200 and length(trim("meeting_capture_participant_corrections"."reason")) between 3 and 500 and "meeting_capture_participant_corrections"."reason" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_participant_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"participant_id" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"artifact_id" text,
	"type" "MeetingCaptureParticipantEventType" NOT NULL,
	"provider_event_id" text,
	"event_fingerprint_sha256" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"source_ordinal" integer NOT NULL,
	"provider_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_participant_events_replay_check" CHECK (("meeting_capture_participant_events"."event_fingerprint_sha256" is null or "meeting_capture_participant_events"."event_fingerprint_sha256" ~ '^[0-9a-f]{64}$') and ("meeting_capture_participant_events"."provider_event_id" is null or length(trim("meeting_capture_participant_events"."provider_event_id")) between 1 and 512) and ("meeting_capture_participant_events"."event_fingerprint_sha256" is not null or "meeting_capture_participant_events"."provider_event_id" is not null)),
	CONSTRAINT "capture_participant_events_revision_check" CHECK ("meeting_capture_participant_events"."provider_revision" >= 0 and "meeting_capture_participant_events"."source_ordinal" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_participants" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"provider_participant_id" text NOT NULL,
	"is_unknown" boolean DEFAULT false NOT NULL,
	"display_name" text,
	"platform" "MeetingCapturePlatform" NOT NULL,
	"is_host" boolean,
	"extra_data" jsonb,
	"email_encrypted" text,
	"email_encryption_key_version" integer,
	"normalized_email_hmac_sha256" text,
	"email_source" "MeetingCaptureParticipantEmailSource" DEFAULT 'NONE' NOT NULL,
	"email_confidence" real,
	"email_verified_at" timestamp with time zone,
	"email_match_evidence_sha256" text,
	"matched_user_id" text,
	"matched_membership_id" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"provider_revision" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"pii_retention_expires_at" timestamp with time zone,
	"pii_purged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_participants_id_org_session_unique" UNIQUE("id","organization_id","session_id"),
	CONSTRAINT "capture_participants_id_org_session_attempt_unique" UNIQUE("id","organization_id","session_id","attempt_id"),
	CONSTRAINT "capture_participants_id_org_session_attempt_recording_unique" UNIQUE("id","organization_id","session_id","attempt_id","provider_recording_id"),
	CONSTRAINT "capture_participants_provider_identity_check" CHECK (length(trim("meeting_capture_participants"."provider")) between 1 and 64 and length(trim("meeting_capture_participants"."provider_recording_id")) between 1 and 512 and length(trim("meeting_capture_participants"."provider_participant_id")) between 1 and 512),
	CONSTRAINT "capture_participants_display_name_check" CHECK ("meeting_capture_participants"."display_name" is null or (length(trim("meeting_capture_participants"."display_name")) between 1 and 240 and "meeting_capture_participants"."display_name" !~ '[[:cntrl:]]' and "meeting_capture_participants"."display_name" !~* '[^[:space:]@]+@[^[:space:]@]+.[^[:space:]@]+' and "meeting_capture_participants"."display_name" !~* '(https?://|www.|bearer|token|password|passcode|secret)')),
	CONSTRAINT "capture_participants_extra_data_check" CHECK ("meeting_capture_participants"."extra_data" is null or (jsonb_typeof("meeting_capture_participants"."extra_data") = 'object' and octet_length("meeting_capture_participants"."extra_data"::text) <= 8192 and ("meeting_capture_participants"."extra_data" - array['role','department','location','participant_type','guest','source_label']) = '{}'::jsonb and not jsonb_path_exists("meeting_capture_participants"."extra_data", '$.* ? (@.type() == "object" || @.type() == "array")') and "meeting_capture_participants"."extra_data"::text !~* '([^[:space:]@]+@[^[:space:]@]+.[^[:space:]@]+|https?://|www.|bearer|token|password|passcode|secret|api[_ -]?key)')),
	CONSTRAINT "capture_participants_email_tuple_check" CHECK (("meeting_capture_participants"."email_source" = 'NONE' and "meeting_capture_participants"."email_encrypted" is null and "meeting_capture_participants"."email_encryption_key_version" is null and "meeting_capture_participants"."normalized_email_hmac_sha256" is null and "meeting_capture_participants"."email_confidence" is null and "meeting_capture_participants"."email_verified_at" is null and "meeting_capture_participants"."email_match_evidence_sha256" is null and "meeting_capture_participants"."matched_user_id" is null and "meeting_capture_participants"."matched_membership_id" is null) or ("meeting_capture_participants"."email_source" = 'RECALL_IDENTIFICATION' and "meeting_capture_participants"."email_encrypted" is not null and "meeting_capture_participants"."email_encryption_key_version" is not null and "meeting_capture_participants"."normalized_email_hmac_sha256" is not null and "meeting_capture_participants"."email_confidence" is not null and "meeting_capture_participants"."email_confidence" between 0 and 1 and "meeting_capture_participants"."email_verified_at" is null and "meeting_capture_participants"."email_match_evidence_sha256" is null and "meeting_capture_participants"."matched_user_id" is null and "meeting_capture_participants"."matched_membership_id" is null) or ("meeting_capture_participants"."email_source" = 'CALENDAR_EXACT' and "meeting_capture_participants"."email_encrypted" is not null and "meeting_capture_participants"."email_encryption_key_version" is not null and "meeting_capture_participants"."normalized_email_hmac_sha256" is not null and "meeting_capture_participants"."email_confidence" = 1 and "meeting_capture_participants"."email_verified_at" is not null and "meeting_capture_participants"."email_match_evidence_sha256" is not null and "meeting_capture_participants"."email_match_evidence_sha256" ~ '^[0-9a-f]{64}$' and "meeting_capture_participants"."matched_user_id" is not null and "meeting_capture_participants"."matched_membership_id" is not null) or ("meeting_capture_participants"."email_source" = 'USER_OVERRIDE' and "meeting_capture_participants"."email_encrypted" is not null and "meeting_capture_participants"."email_encryption_key_version" is not null and "meeting_capture_participants"."normalized_email_hmac_sha256" is not null and "meeting_capture_participants"."email_confidence" = 1 and "meeting_capture_participants"."email_verified_at" is not null and "meeting_capture_participants"."email_match_evidence_sha256" is null)),
	CONSTRAINT "capture_participants_email_envelope_check" CHECK ("meeting_capture_participants"."email_encrypted" is null or ("meeting_capture_participants"."email_encrypted" ~ '^aead1\.[1-9][0-9]*\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$' and split_part("meeting_capture_participants"."email_encrypted", '.', 2)::integer = "meeting_capture_participants"."email_encryption_key_version" and "meeting_capture_participants"."email_encrypted" !~ '@' and "meeting_capture_participants"."normalized_email_hmac_sha256" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "capture_participants_matched_membership_check" CHECK (("meeting_capture_participants"."matched_user_id" is null and "meeting_capture_participants"."matched_membership_id" is null) or ("meeting_capture_participants"."matched_user_id" is not null and "meeting_capture_participants"."matched_membership_id" is not null)),
	CONSTRAINT "capture_participants_unknown_email_check" CHECK (("meeting_capture_participants"."is_unknown" = false) or ("meeting_capture_participants"."provider_participant_id" ~ '^unknown_[0-9a-f]{64}$' and "meeting_capture_participants"."email_source" in ('NONE', 'USER_OVERRIDE'))),
	CONSTRAINT "capture_participants_observation_check" CHECK ("meeting_capture_participants"."last_seen_at" >= "meeting_capture_participants"."first_seen_at"),
	CONSTRAINT "capture_participants_version_check" CHECK ("meeting_capture_participants"."provider_revision" >= 0 and "meeting_capture_participants"."version" > 0),
	CONSTRAINT "capture_participants_pii_purge_check" CHECK ("meeting_capture_participants"."pii_purged_at" is null or ("meeting_capture_participants"."display_name" is null and "meeting_capture_participants"."email_encrypted" is null and "meeting_capture_participants"."email_encryption_key_version" is null and "meeting_capture_participants"."normalized_email_hmac_sha256" is null and "meeting_capture_participants"."email_source" = 'NONE' and "meeting_capture_participants"."email_confidence" is null and "meeting_capture_participants"."email_verified_at" is null and "meeting_capture_participants"."email_match_evidence_sha256" is null and "meeting_capture_participants"."matched_user_id" is null and "meeting_capture_participants"."matched_membership_id" is null and "meeting_capture_participants"."extra_data" is null))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_transcript_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"session_id" text NOT NULL,
	"attempt_id" text NOT NULL,
	"artifact_id" text,
	"provider" text NOT NULL,
	"provider_recording_id" text NOT NULL,
	"provider_transcript_id" text,
	"status" "MeetingCaptureTranscriptRevisionStatus" DEFAULT 'PENDING' NOT NULL,
	"content_sha256" text,
	"provider_revision" integer NOT NULL,
	"utterance_count" integer,
	"segment_count" integer,
	"word_count" integer,
	"requested_at" timestamp with time zone NOT NULL,
	"downloaded_at" timestamp with time zone,
	"parsed_at" timestamp with time zone,
	"canonical_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_transcript_revisions_id_org_session_unique" UNIQUE("id","organization_id","session_id"),
	CONSTRAINT "capture_transcript_revisions_id_org_session_attempt_recording_unique" UNIQUE("id","organization_id","session_id","attempt_id","provider_recording_id"),
	CONSTRAINT "capture_transcript_revisions_provider_check" CHECK (length(trim("meeting_capture_transcript_revisions"."provider")) between 1 and 64 and length(trim("meeting_capture_transcript_revisions"."provider_recording_id")) between 1 and 512 and ("meeting_capture_transcript_revisions"."provider_transcript_id" is null or length(trim("meeting_capture_transcript_revisions"."provider_transcript_id")) between 1 and 512)),
	CONSTRAINT "capture_transcript_revisions_hash_check" CHECK ("meeting_capture_transcript_revisions"."content_sha256" is null or "meeting_capture_transcript_revisions"."content_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_transcript_revisions_counts_check" CHECK ("meeting_capture_transcript_revisions"."provider_revision" >= 0 and ("meeting_capture_transcript_revisions"."utterance_count" is null or "meeting_capture_transcript_revisions"."utterance_count" >= 0) and ("meeting_capture_transcript_revisions"."segment_count" is null or "meeting_capture_transcript_revisions"."segment_count" >= 0) and ("meeting_capture_transcript_revisions"."word_count" is null or "meeting_capture_transcript_revisions"."word_count" >= 0)),
	CONSTRAINT "capture_transcript_revisions_lifecycle_check" CHECK (("meeting_capture_transcript_revisions"."status" = 'PENDING' and "meeting_capture_transcript_revisions"."downloaded_at" is null and "meeting_capture_transcript_revisions"."parsed_at" is null and "meeting_capture_transcript_revisions"."canonical_at" is null and "meeting_capture_transcript_revisions"."superseded_at" is null and "meeting_capture_transcript_revisions"."failed_at" is null and "meeting_capture_transcript_revisions"."failure_code" is null) or ("meeting_capture_transcript_revisions"."status" = 'DOWNLOADED' and "meeting_capture_transcript_revisions"."downloaded_at" is not null and "meeting_capture_transcript_revisions"."downloaded_at" >= "meeting_capture_transcript_revisions"."requested_at" and "meeting_capture_transcript_revisions"."content_sha256" is not null and "meeting_capture_transcript_revisions"."parsed_at" is null and "meeting_capture_transcript_revisions"."canonical_at" is null and "meeting_capture_transcript_revisions"."superseded_at" is null and "meeting_capture_transcript_revisions"."failed_at" is null and "meeting_capture_transcript_revisions"."failure_code" is null) or ("meeting_capture_transcript_revisions"."status" = 'PARSED' and "meeting_capture_transcript_revisions"."downloaded_at" is not null and "meeting_capture_transcript_revisions"."downloaded_at" >= "meeting_capture_transcript_revisions"."requested_at" and "meeting_capture_transcript_revisions"."parsed_at" is not null and "meeting_capture_transcript_revisions"."parsed_at" >= "meeting_capture_transcript_revisions"."downloaded_at" and "meeting_capture_transcript_revisions"."content_sha256" is not null and "meeting_capture_transcript_revisions"."canonical_at" is null and "meeting_capture_transcript_revisions"."superseded_at" is null and "meeting_capture_transcript_revisions"."failed_at" is null and "meeting_capture_transcript_revisions"."failure_code" is null) or ("meeting_capture_transcript_revisions"."status" = 'CANONICAL' and "meeting_capture_transcript_revisions"."artifact_id" is not null and "meeting_capture_transcript_revisions"."downloaded_at" is not null and "meeting_capture_transcript_revisions"."downloaded_at" >= "meeting_capture_transcript_revisions"."requested_at" and "meeting_capture_transcript_revisions"."parsed_at" is not null and "meeting_capture_transcript_revisions"."parsed_at" >= "meeting_capture_transcript_revisions"."downloaded_at" and "meeting_capture_transcript_revisions"."canonical_at" is not null and "meeting_capture_transcript_revisions"."canonical_at" >= "meeting_capture_transcript_revisions"."parsed_at" and "meeting_capture_transcript_revisions"."content_sha256" is not null and "meeting_capture_transcript_revisions"."superseded_at" is null and "meeting_capture_transcript_revisions"."failed_at" is null and "meeting_capture_transcript_revisions"."failure_code" is null) or ("meeting_capture_transcript_revisions"."status" = 'SUPERSEDED' and "meeting_capture_transcript_revisions"."downloaded_at" is not null and "meeting_capture_transcript_revisions"."parsed_at" is not null and "meeting_capture_transcript_revisions"."parsed_at" >= "meeting_capture_transcript_revisions"."downloaded_at" and "meeting_capture_transcript_revisions"."superseded_at" is not null and "meeting_capture_transcript_revisions"."superseded_at" >= "meeting_capture_transcript_revisions"."parsed_at" and "meeting_capture_transcript_revisions"."content_sha256" is not null and "meeting_capture_transcript_revisions"."failed_at" is null and "meeting_capture_transcript_revisions"."failure_code" is null) or ("meeting_capture_transcript_revisions"."status" = 'FAILED' and "meeting_capture_transcript_revisions"."failed_at" is not null and "meeting_capture_transcript_revisions"."failed_at" >= "meeting_capture_transcript_revisions"."requested_at" and "meeting_capture_transcript_revisions"."failure_code" is not null and length(trim("meeting_capture_transcript_revisions"."failure_code")) between 1 and 120 and "meeting_capture_transcript_revisions"."canonical_at" is null and "meeting_capture_transcript_revisions"."superseded_at" is null))
);
--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "organization_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "capture_session_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "capture_attempt_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_recording_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "capture_transcript_revision_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_capture_participant_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "effective_capture_participant_id" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "lineage_key_sha256" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "source_ordinal" integer;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "speaker_cluster" text;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_attribution_source" "MeetingCaptureAttributionSource";--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "provider_attribution_confidence" real;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "effective_attribution_source" "MeetingCaptureAttributionSource";--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "effective_attribution_confidence" real;--> statement-breakpoint
ALTER TABLE "transcription_segments" ADD COLUMN IF NOT EXISTS "attribution_version" integer;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "capture_attempt_id" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "provider_recording_id" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "capture_transcript_revision_id" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "capture_content_sha256" text;--> statement-breakpoint
ALTER TABLE "transcriptions" ADD COLUMN IF NOT EXISTS "capture_revision_link_state" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "capture_session_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "capture_attempt_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "provider_recording_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "capture_transcript_revision_id" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "capture_revision_link_state" text;--> statement-breakpoint
ALTER TABLE "meeting_search_chunks" ADD COLUMN IF NOT EXISTS "capture_participant_id" text;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "transcription_segments" segment
    JOIN "transcriptions" transcription ON transcription."id" = segment."transcription_id"
    WHERE (segment."organization_id" IS NOT NULL AND segment."organization_id" IS DISTINCT FROM transcription."organization_id")
       OR (segment."capture_session_id" IS NOT NULL AND segment."capture_session_id" IS DISTINCT FROM transcription."capture_session_id")
  ) THEN RAISE EXCEPTION '0078 preexisting transcription segment lineage mismatch'; END IF;
  IF EXISTS (
    SELECT 1 FROM "transcription_segments" segment
    JOIN "meeting_capture_transcript_revisions" revision ON revision."id"=segment."capture_transcript_revision_id"
    WHERE (segment."organization_id",segment."capture_session_id",segment."capture_attempt_id",segment."provider_recording_id")
      IS DISTINCT FROM (revision."organization_id",revision."session_id",revision."attempt_id",revision."provider_recording_id")
  ) THEN RAISE EXCEPTION '0078 preexisting transcription segment revision lineage mismatch'; END IF;
END $$;--> statement-breakpoint
UPDATE "transcription_segments" segment SET
  "organization_id" = COALESCE(segment."organization_id", transcription."organization_id"),
  "capture_session_id" = COALESCE(segment."capture_session_id", transcription."capture_session_id")
FROM "transcriptions" transcription
WHERE segment."transcription_id" = transcription."id"
  AND (segment."organization_id" IS NULL OR segment."capture_session_id" IS NULL);--> statement-breakpoint
UPDATE "transcription_segments" segment SET
  "organization_id" = COALESCE(segment."organization_id", revision."organization_id"),
  "capture_session_id" = COALESCE(segment."capture_session_id", revision."session_id"),
  "capture_attempt_id" = COALESCE(segment."capture_attempt_id", revision."attempt_id"),
  "provider_recording_id" = COALESCE(segment."provider_recording_id", revision."provider_recording_id")
FROM "meeting_capture_transcript_revisions" revision
WHERE segment."capture_transcript_revision_id"=revision."id"
  AND (segment."organization_id" IS NULL OR segment."capture_session_id" IS NULL OR segment."capture_attempt_id" IS NULL OR segment."provider_recording_id" IS NULL);--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "meeting_search_chunks" chunk
    JOIN "transcriptions" transcription ON transcription."id" = chunk."transcription_id"
    WHERE chunk."organization_id" IS DISTINCT FROM transcription."organization_id"
  ) THEN RAISE EXCEPTION '0078 preexisting search chunk tenant mismatch'; END IF;
  IF EXISTS (
    SELECT 1 FROM "meeting_search_chunks" chunk
    JOIN "transcriptions" transcription ON transcription."id" = chunk."transcription_id" AND transcription."organization_id" = chunk."organization_id"
    WHERE chunk."capture_session_id" IS NOT NULL AND chunk."capture_session_id" IS DISTINCT FROM transcription."capture_session_id"
  ) THEN RAISE EXCEPTION '0078 preexisting search chunk lineage mismatch'; END IF;
  IF EXISTS (
    SELECT 1 FROM "meeting_search_chunks" chunk
    JOIN "meeting_capture_transcript_revisions" revision ON revision."id"=chunk."capture_transcript_revision_id"
    WHERE (chunk."organization_id",chunk."capture_session_id",chunk."capture_attempt_id",chunk."provider_recording_id")
      IS DISTINCT FROM (revision."organization_id",revision."session_id",revision."attempt_id",revision."provider_recording_id")
  ) THEN RAISE EXCEPTION '0078 preexisting search chunk revision lineage mismatch'; END IF;
END $$;--> statement-breakpoint
UPDATE "meeting_search_chunks" chunk SET
  "capture_session_id" = COALESCE(chunk."capture_session_id", transcription."capture_session_id")
FROM "transcriptions" transcription
WHERE chunk."transcription_id" = transcription."id" AND chunk."organization_id" = transcription."organization_id"
  AND chunk."capture_session_id" IS NULL;--> statement-breakpoint
UPDATE "meeting_search_chunks" chunk SET
  "capture_session_id" = COALESCE(chunk."capture_session_id", revision."session_id"),
  "capture_attempt_id" = COALESCE(chunk."capture_attempt_id", revision."attempt_id"),
  "provider_recording_id" = COALESCE(chunk."provider_recording_id", revision."provider_recording_id")
FROM "meeting_capture_transcript_revisions" revision
WHERE chunk."capture_transcript_revision_id"=revision."id"
  AND (chunk."capture_session_id" IS NULL OR chunk."capture_attempt_id" IS NULL OR chunk."provider_recording_id" IS NULL);--> statement-breakpoint
-- Pre-0078 Recall rows have no provable capture revision. Downgrade rather than
-- fabricate a revision or participant identity; valid linked Recall rows are preserved.
UPDATE "transcriptions" SET "source" = 'LEGACY', "is_canonical" = false,
  "capture_attempt_id" = NULL, "provider_recording_id" = NULL,
  "capture_transcript_revision_id" = NULL, "capture_content_sha256" = NULL,
  "capture_revision_link_state" = NULL
WHERE "source" = 'RECALL_CANONICAL' AND ("capture_transcript_revision_id" IS NULL OR "capture_attempt_id" IS NULL OR "provider_recording_id" IS NULL);--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname='transcription_segments_id_org_session_unique') THEN ALTER TABLE "public"."transcription_segments" ADD CONSTRAINT "transcription_segments_id_org_session_unique" UNIQUE("id","organization_id","capture_session_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname='transcription_segments_id_org_session_attempt_recording_unique') THEN ALTER TABLE "public"."transcription_segments" ADD CONSTRAINT "transcription_segments_id_org_session_attempt_recording_unique" UNIQUE("id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='transcriptions' AND c.conname='transcriptions_id_org_capture_unique') THEN ALTER TABLE "public"."transcriptions" ADD CONSTRAINT "transcriptions_id_org_capture_unique" UNIQUE("id","organization_id","capture_session_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='transcriptions' AND c.conname='transcriptions_id_org_capture_attempt_recording_unique') THEN ALTER TABLE "public"."transcriptions" ADD CONSTRAINT "transcriptions_id_org_capture_attempt_recording_unique" UNIQUE("id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='meeting_capture_artifacts' AND c.conname='capture_artifacts_id_org_session_attempt_unique') THEN ALTER TABLE "public"."meeting_capture_artifacts" ADD CONSTRAINT "capture_artifacts_id_org_session_attempt_unique" UNIQUE("id","organization_id","session_id","attempt_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='meeting_capture_artifacts' AND c.conname='capture_artifacts_id_org_session_attempt_recording_unique') THEN ALTER TABLE "public"."meeting_capture_artifacts" ADD CONSTRAINT "capture_artifacts_id_org_session_attempt_recording_unique" UNIQUE("id","organization_id","session_id","attempt_id","provider_recording_id"); END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='meeting_capture_attempts' AND c.conname='capture_attempts_id_org_session_unique') THEN ALTER TABLE "public"."meeting_capture_attempts" ADD CONSTRAINT "capture_attempts_id_org_session_unique" UNIQUE("id","organization_id","session_id"); END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segment_attribution_corrections' AND c.conname = 'segment_attribution_corrections_after_participant_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segment_attribution_corrections"
      ADD CONSTRAINT "segment_attribution_corrections_after_participant_tenant_fk"
      FOREIGN KEY ("after_participant_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segment_attribution_corrections' AND c.conname = 'segment_attribution_corrections_before_participant_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segment_attribution_corrections"
      ADD CONSTRAINT "segment_attribution_corrections_before_participant_tenant_fk"
      FOREIGN KEY ("before_participant_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segment_attribution_corrections' AND c.conname = 'segment_attribution_corrections_segment_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segment_attribution_corrections"
      ADD CONSTRAINT "segment_attribution_corrections_segment_tenant_fk"
      FOREIGN KEY ("segment_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."transcription_segments"("id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participant_corrections' AND c.conname = 'capture_participant_corrections_participant_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participant_corrections"
      ADD CONSTRAINT "capture_participant_corrections_participant_tenant_fk"
      FOREIGN KEY ("participant_id","organization_id","session_id","attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participant_events' AND c.conname = 'capture_participant_events_participant_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participant_events"
      ADD CONSTRAINT "capture_participant_events_participant_tenant_fk"
      FOREIGN KEY ("participant_id","organization_id","session_id","attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participant_events' AND c.conname = 'capture_participant_events_artifact_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participant_events"
      ADD CONSTRAINT "capture_participant_events_artifact_tenant_fk"
      FOREIGN KEY ("artifact_id","organization_id","session_id","attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_artifacts"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participants' AND c.conname = 'meeting_capture_participants_organization_id_organization_id_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participants"
      ADD CONSTRAINT "meeting_capture_participants_organization_id_organization_id_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participants' AND c.conname = 'capture_participants_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participants"
      ADD CONSTRAINT "capture_participants_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participants' AND c.conname = 'capture_participants_attempt_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participants"
      ADD CONSTRAINT "capture_participants_attempt_session_tenant_fk"
      FOREIGN KEY ("attempt_id","organization_id","session_id") REFERENCES "public"."meeting_capture_attempts"("id","organization_id","session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_participants' AND c.conname = 'capture_participants_matched_membership_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_participants"
      ADD CONSTRAINT "capture_participants_matched_membership_tenant_fk"
      FOREIGN KEY ("matched_membership_id","organization_id","matched_user_id") REFERENCES "public"."member"("id","organization_id","user_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_transcript_revisions' AND c.conname = 'capture_transcript_revisions_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_revisions"
      ADD CONSTRAINT "capture_transcript_revisions_session_tenant_fk"
      FOREIGN KEY ("session_id","organization_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_transcript_revisions' AND c.conname = 'capture_transcript_revisions_attempt_session_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_revisions"
      ADD CONSTRAINT "capture_transcript_revisions_attempt_session_tenant_fk"
      FOREIGN KEY ("attempt_id","organization_id","session_id") REFERENCES "public"."meeting_capture_attempts"("id","organization_id","session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_capture_transcript_revisions' AND c.conname = 'capture_transcript_revisions_artifact_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_transcript_revisions"
      ADD CONSTRAINT "capture_transcript_revisions_artifact_tenant_fk"
      FOREIGN KEY ("artifact_id","organization_id","session_id","attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_artifacts"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "segment_attribution_corrections_version_uidx" ON "transcription_segment_attribution_corrections" USING btree ("segment_id","resulting_version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "segment_attribution_corrections_session_order_idx" ON "transcription_segment_attribution_corrections" USING btree ("organization_id","capture_session_id","corrected_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_participant_corrections_version_uidx" ON "meeting_capture_participant_corrections" USING btree ("participant_id","resulting_version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participant_corrections_order_idx" ON "meeting_capture_participant_corrections" USING btree ("organization_id","session_id","participant_id","resulting_version");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_participant_events_provider_event_uidx" ON "meeting_capture_participant_events" USING btree ("organization_id","attempt_id","provider_recording_id","provider_event_id") WHERE "meeting_capture_participant_events"."provider_event_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_participant_events_fingerprint_uidx" ON "meeting_capture_participant_events" USING btree ("organization_id","attempt_id","provider_recording_id","event_fingerprint_sha256") WHERE "meeting_capture_participant_events"."event_fingerprint_sha256" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_participant_events_source_ordinal_uidx" ON "meeting_capture_participant_events" USING btree ("organization_id","attempt_id","provider_recording_id","source_ordinal");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participant_events_participant_order_idx" ON "meeting_capture_participant_events" USING btree ("organization_id","attempt_id","provider_recording_id","participant_id","occurred_at","source_ordinal","provider_revision","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participant_events_session_order_idx" ON "meeting_capture_participant_events" USING btree ("organization_id","attempt_id","provider_recording_id","occurred_at","source_ordinal","provider_revision","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_participants_org_provider_recording_participant_uidx" ON "meeting_capture_participants" USING btree ("organization_id","provider","provider_recording_id","provider_participant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participants_org_session_seen_idx" ON "meeting_capture_participants" USING btree ("organization_id","session_id","last_seen_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participants_org_attempt_idx" ON "meeting_capture_participants" USING btree ("organization_id","attempt_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participants_org_email_hmac_idx" ON "meeting_capture_participants" USING btree ("organization_id","normalized_email_hmac_sha256") WHERE "meeting_capture_participants"."normalized_email_hmac_sha256" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_participants_pii_purge_idx" ON "meeting_capture_participants" USING btree ("pii_retention_expires_at") WHERE "meeting_capture_participants"."pii_purged_at" is null and "meeting_capture_participants"."pii_retention_expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_transcript_revisions_recording_revision_uidx" ON "meeting_capture_transcript_revisions" USING btree ("organization_id","provider","provider_recording_id","provider_revision");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_transcript_revisions_provider_transcript_uidx" ON "meeting_capture_transcript_revisions" USING btree ("organization_id","provider","provider_transcript_id","provider_revision") WHERE "meeting_capture_transcript_revisions"."provider_transcript_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_transcript_revisions_session_content_uidx" ON "meeting_capture_transcript_revisions" USING btree ("organization_id","session_id","content_sha256") WHERE "meeting_capture_transcript_revisions"."content_sha256" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_transcript_revisions_one_canonical_uidx" ON "meeting_capture_transcript_revisions" USING btree ("organization_id","session_id") WHERE "meeting_capture_transcript_revisions"."status" = 'CANONICAL';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_transcript_revisions_lifecycle_idx" ON "meeting_capture_transcript_revisions" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_transcript_revisions_session_revision_idx" ON "meeting_capture_transcript_revisions" USING btree ("organization_id","session_id","provider_revision");--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname = 'transcription_segments_transcription_capture_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segments"
      ADD CONSTRAINT "transcription_segments_transcription_capture_tenant_fk"
      FOREIGN KEY ("transcription_id","organization_id","capture_session_id") REFERENCES "public"."transcriptions"("id","organization_id","capture_session_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname = 'transcription_segments_revision_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segments"
      ADD CONSTRAINT "transcription_segments_revision_tenant_fk"
      FOREIGN KEY ("capture_transcript_revision_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_transcript_revisions"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname = 'transcription_segments_provider_participant_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segments"
      ADD CONSTRAINT "transcription_segments_provider_participant_tenant_fk"
      FOREIGN KEY ("provider_capture_participant_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcription_segments' AND c.conname = 'transcription_segments_effective_participant_tenant_fk'
  ) THEN
    ALTER TABLE "transcription_segments"
      ADD CONSTRAINT "transcription_segments_effective_participant_tenant_fk"
      FOREIGN KEY ("effective_capture_participant_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='transcriptions' AND c.conname = 'transcriptions_capture_revision_tenant_fk'
  ) THEN
    ALTER TABLE "transcriptions"
      ADD CONSTRAINT "transcriptions_capture_revision_tenant_fk"
      FOREIGN KEY ("capture_transcript_revision_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_transcript_revisions"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_search_chunks' AND c.conname = 'meeting_search_chunks_capture_revision_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_search_chunks"
      ADD CONSTRAINT "meeting_search_chunks_capture_revision_tenant_fk"
      FOREIGN KEY ("capture_transcript_revision_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_transcript_revisions"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='public' AND t.relname='meeting_search_chunks' AND c.conname = 'meeting_search_chunks_capture_participant_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_search_chunks"
      ADD CONSTRAINT "meeting_search_chunks_capture_participant_tenant_fk"
      FOREIGN KEY ("capture_participant_id","organization_id","capture_session_id","capture_attempt_id","provider_recording_id") REFERENCES "public"."meeting_capture_participants"("id","organization_id","session_id","attempt_id","provider_recording_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcription_segments_revision_lineage_uidx" ON "transcription_segments" USING btree ("capture_transcript_revision_id","lineage_key_sha256") WHERE "transcription_segments"."capture_transcript_revision_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcription_segments_capture_session_order_idx" ON "transcription_segments" USING btree ("organization_id","capture_session_id","capture_transcript_revision_id","source_ordinal");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transcription_segments_effective_participant_time_idx" ON "transcription_segments" USING btree ("organization_id","capture_session_id","effective_capture_participant_id","start_time");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transcriptions_capture_revision_uidx" ON "transcriptions" USING btree ("organization_id","capture_transcript_revision_id") WHERE "transcriptions"."capture_transcript_revision_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_search_chunks_capture_revision_idx" ON "meeting_search_chunks" USING btree ("organization_id","capture_session_id","capture_attempt_id","provider_recording_id","capture_transcript_revision_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_search_chunks_capture_participant_idx" ON "meeting_search_chunks" USING btree ("organization_id","capture_session_id","capture_attempt_id","provider_recording_id","capture_participant_id");--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_lineage_check" CHECK (("transcription_segments"."capture_transcript_revision_id" is null and "transcription_segments"."capture_attempt_id" is null and "transcription_segments"."provider_recording_id" is null and "transcription_segments"."lineage_key_sha256" is null and "transcription_segments"."source_ordinal" is null) or ("transcription_segments"."capture_transcript_revision_id" is not null and "transcription_segments"."organization_id" is not null and "transcription_segments"."capture_session_id" is not null and "transcription_segments"."capture_attempt_id" is not null and "transcription_segments"."provider_recording_id" is not null and "transcription_segments"."lineage_key_sha256" is not null and "transcription_segments"."lineage_key_sha256" ~ '^[0-9a-f]{64}$' and "transcription_segments"."source_ordinal" is not null and "transcription_segments"."source_ordinal" >= 0)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_attribution_tuple_check" CHECK (("transcription_segments"."provider_capture_participant_id" is null and "transcription_segments"."provider_attribution_source" is null and "transcription_segments"."provider_attribution_confidence" is null) or ("transcription_segments"."provider_capture_participant_id" is not null and "transcription_segments"."provider_attribution_source" is not null and "transcription_segments"."provider_attribution_source" in ('RECALL_IDENTIFICATION', 'PROVIDER_PARTICIPANT_ID', 'SPEAKER_CLUSTER', 'UNKNOWN') and "transcription_segments"."provider_attribution_confidence" is not null and "transcription_segments"."provider_attribution_confidence" between 0 and 1)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_effective_attribution_tuple_check" CHECK (("transcription_segments"."effective_capture_participant_id" is null and "transcription_segments"."effective_attribution_source" is null and "transcription_segments"."effective_attribution_confidence" is null and "transcription_segments"."attribution_version" is null) or ("transcription_segments"."effective_capture_participant_id" is not null and "transcription_segments"."effective_attribution_source" is not null and "transcription_segments"."effective_attribution_source" in ('RECALL_IDENTIFICATION', 'PROVIDER_PARTICIPANT_ID', 'CALENDAR_EXACT', 'USER_OVERRIDE', 'SPEAKER_CLUSTER', 'UNKNOWN') and "transcription_segments"."effective_attribution_confidence" is not null and "transcription_segments"."effective_attribution_confidence" between 0 and 1 and "transcription_segments"."attribution_version" is not null and "transcription_segments"."attribution_version" > 0)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_attribution_session_check" CHECK (("transcription_segments"."provider_capture_participant_id" is null and "transcription_segments"."effective_capture_participant_id" is null) or ("transcription_segments"."organization_id" is not null and "transcription_segments"."capture_session_id" is not null)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_finalized_capture_attribution_check" CHECK ("transcription_segments"."capture_transcript_revision_id" is null or ("transcription_segments"."is_final" = true and "transcription_segments"."provider_capture_participant_id" is not null and "transcription_segments"."effective_capture_participant_id" is not null and "transcription_segments"."provider_attribution_source" is not null and "transcription_segments"."provider_attribution_confidence" is not null and "transcription_segments"."effective_attribution_source" is not null and "transcription_segments"."effective_attribution_confidence" is not null and "transcription_segments"."attribution_version" is not null)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcription_segments" ADD CONSTRAINT "transcription_segments_speaker_cluster_check" CHECK ("transcription_segments"."speaker_cluster" is null or (length(trim("transcription_segments"."speaker_cluster")) between 1 and 200 and "transcription_segments"."speaker_cluster" !~ '[[:cntrl:]]')); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "transcriptions" ADD CONSTRAINT "transcriptions_capture_revision_check" CHECK (("transcriptions"."source" = 'RECALL_CANONICAL' and "transcriptions"."capture_transcript_revision_id" is not null and "transcriptions"."capture_content_sha256" is not null and "transcriptions"."capture_content_sha256" ~ '^[0-9a-f]{64}$' and "transcriptions"."capture_content_sha256" = encode(sha256(convert_to("transcriptions"."full_text", 'UTF8')), 'hex') and "transcriptions"."capture_revision_link_state" = 'CURRENT_CANONICAL' and "transcriptions"."capture_session_id" is not null and "transcriptions"."capture_attempt_id" is not null and "transcriptions"."provider_recording_id" is not null and "transcriptions"."is_canonical" = true) or ("transcriptions"."source" <> 'RECALL_CANONICAL' and "transcriptions"."capture_transcript_revision_id" is null and "transcriptions"."capture_content_sha256" is null and "transcriptions"."capture_revision_link_state" is null and "transcriptions"."capture_attempt_id" is null and "transcriptions"."provider_recording_id" is null)); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN ALTER TABLE "meeting_search_chunks" ADD CONSTRAINT "meeting_search_chunks_canonical_capture_lineage_check" CHECK (("meeting_search_chunks"."capture_transcript_revision_id" is null and "meeting_search_chunks"."capture_revision_link_state" is null and "meeting_search_chunks"."capture_attempt_id" is null and "meeting_search_chunks"."provider_recording_id" is null and "meeting_search_chunks"."capture_participant_id" is null) or ("meeting_search_chunks"."capture_transcript_revision_id" is not null and "meeting_search_chunks"."capture_revision_link_state" in ('CURRENT_CANONICAL', 'HISTORICAL') and "meeting_search_chunks"."capture_session_id" is not null and "meeting_search_chunks"."capture_attempt_id" is not null and "meeting_search_chunks"."provider_recording_id" is not null)); EXCEPTION WHEN duplicate_object THEN null; END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_fingerprint_field"(value text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE WHEN value IS NULL THEN '-' ELSE octet_length(value)::text || ':' || value END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_participant_identity_fingerprint"(row_value "meeting_capture_participants") RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    capture_fingerprint_field(row_value.display_name),
    capture_fingerprint_field(row_value.email_encrypted),
    capture_fingerprint_field(row_value.email_encryption_key_version::text),
    capture_fingerprint_field(row_value.normalized_email_hmac_sha256),
    capture_fingerprint_field(row_value.matched_user_id),
    capture_fingerprint_field(row_value.matched_membership_id),
    capture_fingerprint_field(row_value.email_source::text),
    capture_fingerprint_field(row_value.email_confidence::text),
    capture_fingerprint_field(CASE WHEN row_value.email_verified_at IS NULL THEN NULL ELSE floor(extract(epoch from row_value.email_verified_at) * 1000)::bigint::text END),
    capture_fingerprint_field(row_value.email_match_evidence_sha256),
    capture_fingerprint_field(row_value.is_unknown::text),
    capture_fingerprint_field(row_value.version::text)
  ), 'UTF8')), 'hex')
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_participant_update_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF (NEW.organization_id,NEW.session_id,NEW.attempt_id,NEW.provider,NEW.provider_recording_id,NEW.provider_participant_id,NEW.is_unknown,NEW.platform,NEW.is_host)
     IS DISTINCT FROM (OLD.organization_id,OLD.session_id,OLD.attempt_id,OLD.provider,OLD.provider_recording_id,OLD.provider_participant_id,OLD.is_unknown,OLD.platform,OLD.is_host) THEN RAISE EXCEPTION 'capture participant provider identity is immutable'; END IF;
  IF NEW.provider_revision < OLD.provider_revision THEN RAISE EXCEPTION 'capture participant provider revision cannot decrease'; END IF;
  IF (NEW.display_name,NEW.extra_data,NEW.email_encrypted,NEW.email_encryption_key_version,NEW.normalized_email_hmac_sha256,NEW.email_source,NEW.email_confidence,NEW.email_verified_at,NEW.email_match_evidence_sha256,NEW.matched_user_id,NEW.matched_membership_id)
     IS DISTINCT FROM (OLD.display_name,OLD.extra_data,OLD.email_encrypted,OLD.email_encryption_key_version,OLD.normalized_email_hmac_sha256,OLD.email_source,OLD.email_confidence,OLD.email_verified_at,OLD.email_match_evidence_sha256,OLD.matched_user_id,OLD.matched_membership_id) THEN
    IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'capture participant identity update requires version CAS'; END IF;
  ELSIF NEW.version <> OLD.version THEN RAISE EXCEPTION 'capture participant version changed without identity correction'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_participant_insert_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.email_source = 'USER_OVERRIDE' THEN RAISE EXCEPTION 'USER_OVERRIDE participant identity requires correction provenance'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_participant_insert_guard_trg" ON "meeting_capture_participants";--> statement-breakpoint
CREATE TRIGGER "capture_participant_insert_guard_trg" BEFORE INSERT ON "meeting_capture_participants" FOR EACH ROW EXECUTE FUNCTION "public"."capture_participant_insert_guard"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_participant_update_guard_trg" ON "meeting_capture_participants";--> statement-breakpoint
CREATE TRIGGER "capture_participant_update_guard_trg" BEFORE UPDATE ON "meeting_capture_participants" FOR EACH ROW EXECUTE FUNCTION "public"."capture_participant_update_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_participant_audit_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE audit "meeting_capture_participant_corrections"; BEGIN
  IF NEW.pii_purged_at IS NOT NULL AND OLD.pii_purged_at IS NULL THEN
    IF NEW.display_name IS NULL AND NEW.extra_data IS NULL AND NEW.email_encrypted IS NULL AND NEW.email_encryption_key_version IS NULL AND NEW.normalized_email_hmac_sha256 IS NULL AND NEW.email_source='NONE' AND NEW.email_confidence IS NULL AND NEW.email_verified_at IS NULL AND NEW.email_match_evidence_sha256 IS NULL AND NEW.matched_user_id IS NULL AND NEW.matched_membership_id IS NULL
       AND (NEW.first_seen_at,NEW.last_seen_at,NEW.provider_revision) IS NOT DISTINCT FROM (OLD.first_seen_at,OLD.last_seen_at,OLD.provider_revision) THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'PII purge may only clear the exact identity projection';
  END IF;
  IF (NEW.display_name,NEW.extra_data,NEW.email_encrypted,NEW.email_encryption_key_version,NEW.normalized_email_hmac_sha256,NEW.email_source,NEW.email_confidence,NEW.email_verified_at,NEW.email_match_evidence_sha256,NEW.matched_user_id,NEW.matched_membership_id)
     IS NOT DISTINCT FROM (OLD.display_name,OLD.extra_data,OLD.email_encrypted,OLD.email_encryption_key_version,OLD.normalized_email_hmac_sha256,OLD.email_source,OLD.email_confidence,OLD.email_verified_at,OLD.email_match_evidence_sha256,OLD.matched_user_id,OLD.matched_membership_id) THEN RETURN NULL; END IF;
  SELECT * INTO audit FROM "meeting_capture_participant_corrections" a WHERE a.participant_id=NEW.id AND a.organization_id=NEW.organization_id AND a.session_id=NEW.session_id AND a.attempt_id=NEW.attempt_id AND a.provider_recording_id=NEW.provider_recording_id AND a.expected_version=OLD.version AND a.resulting_version=NEW.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'capture participant correction audit is required in the same transaction'; END IF;
  IF audit.before_identity_fingerprint_sha256 <> capture_participant_identity_fingerprint(OLD) OR audit.after_identity_fingerprint_sha256 <> capture_participant_identity_fingerprint(NEW)
     OR audit.before_email_hmac_sha256 IS DISTINCT FROM OLD.normalized_email_hmac_sha256 OR audit.after_email_hmac_sha256 IS DISTINCT FROM NEW.normalized_email_hmac_sha256
     OR audit.before_matched_user_id IS DISTINCT FROM OLD.matched_user_id OR audit.after_matched_user_id IS DISTINCT FROM NEW.matched_user_id
     OR audit.before_matched_membership_id IS DISTINCT FROM OLD.matched_membership_id OR audit.after_matched_membership_id IS DISTINCT FROM NEW.matched_membership_id
     OR audit.before_email_source::text IS DISTINCT FROM OLD.email_source::text OR audit.after_email_source::text IS DISTINCT FROM NEW.email_source::text
     OR audit.before_email_confidence IS DISTINCT FROM OLD.email_confidence OR audit.after_email_confidence IS DISTINCT FROM NEW.email_confidence
     OR audit.before_email_verified_at IS DISTINCT FROM OLD.email_verified_at OR audit.after_email_verified_at IS DISTINCT FROM NEW.email_verified_at
     OR audit.before_email_match_evidence_sha256 IS DISTINCT FROM OLD.email_match_evidence_sha256 OR audit.after_email_match_evidence_sha256 IS DISTINCT FROM NEW.email_match_evidence_sha256
     OR audit.attribution_source::text IS DISTINCT FROM NEW.email_source::text THEN RAISE EXCEPTION 'capture participant correction audit does not match OLD/NEW truth'; END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_participant_audit_guard_trg" ON "meeting_capture_participants";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "capture_participant_audit_guard_trg" AFTER UPDATE ON "meeting_capture_participants" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."capture_participant_audit_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_revision_update_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE allowed boolean; BEGIN
  IF (NEW.organization_id,NEW.session_id,NEW.attempt_id,NEW.provider,NEW.provider_recording_id,NEW.provider_transcript_id,NEW.provider_revision,NEW.requested_at) IS DISTINCT FROM (OLD.organization_id,OLD.session_id,OLD.attempt_id,OLD.provider,OLD.provider_recording_id,OLD.provider_transcript_id,OLD.provider_revision,OLD.requested_at) THEN RAISE EXCEPTION 'capture transcript revision provider lineage is immutable'; END IF;
  allowed := OLD.status=NEW.status OR (OLD.status='PENDING' AND NEW.status IN ('DOWNLOADED','FAILED')) OR (OLD.status='DOWNLOADED' AND NEW.status IN ('PARSED','FAILED')) OR (OLD.status='PARSED' AND NEW.status IN ('CANONICAL','FAILED')) OR (OLD.status='CANONICAL' AND NEW.status='SUPERSEDED');
  IF NOT allowed THEN RAISE EXCEPTION 'capture transcript revision lifecycle is not monotonic'; END IF;
  IF NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256 AND NOT (OLD.status='PENDING' AND NEW.status='DOWNLOADED' AND OLD.content_sha256 IS NULL AND NEW.content_sha256 IS NOT NULL) THEN RAISE EXCEPTION 'capture transcript revision content is immutable outside download transition'; END IF;
  IF NEW.artifact_id IS DISTINCT FROM OLD.artifact_id AND NOT (OLD.status='PENDING' AND NEW.status='DOWNLOADED' AND OLD.artifact_id IS NULL AND NEW.artifact_id IS NOT NULL) THEN RAISE EXCEPTION 'capture transcript revision artifact is immutable outside download transition'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_revision_update_guard_trg" ON "meeting_capture_transcript_revisions";--> statement-breakpoint
CREATE TRIGGER "capture_revision_update_guard_trg" BEFORE UPDATE ON "meeting_capture_transcript_revisions" FOR EACH ROW EXECUTE FUNCTION "public"."capture_revision_update_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_segment_update_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF (NEW.organization_id,NEW.capture_session_id,NEW.capture_attempt_id,NEW.provider_recording_id,NEW.capture_transcript_revision_id,NEW.lineage_key_sha256,NEW.source_ordinal,NEW.provider_capture_participant_id,NEW.provider_attribution_source,NEW.provider_attribution_confidence) IS DISTINCT FROM (OLD.organization_id,OLD.capture_session_id,OLD.capture_attempt_id,OLD.provider_recording_id,OLD.capture_transcript_revision_id,OLD.lineage_key_sha256,OLD.source_ordinal,OLD.provider_capture_participant_id,OLD.provider_attribution_source,OLD.provider_attribution_confidence) THEN RAISE EXCEPTION 'capture segment provider lineage and attribution are immutable'; END IF;
  IF (NEW.effective_capture_participant_id,NEW.effective_attribution_source,NEW.effective_attribution_confidence) IS DISTINCT FROM (OLD.effective_capture_participant_id,OLD.effective_attribution_source,OLD.effective_attribution_confidence) THEN IF NEW.attribution_version <> OLD.attribution_version+1 THEN RAISE EXCEPTION 'capture segment effective attribution requires version CAS'; END IF; ELSIF NEW.attribution_version IS DISTINCT FROM OLD.attribution_version THEN RAISE EXCEPTION 'capture segment attribution version changed without correction'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_segment_unknown_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.provider_attribution_source='UNKNOWN' AND NOT EXISTS (SELECT 1 FROM meeting_capture_participants p WHERE p.id=NEW.provider_capture_participant_id AND p.organization_id=NEW.organization_id AND p.session_id=NEW.capture_session_id AND p.attempt_id=NEW.capture_attempt_id AND p.provider_recording_id=NEW.provider_recording_id AND p.is_unknown=true) THEN RAISE EXCEPTION 'UNKNOWN provider attribution requires deterministic UNKNOWN participant'; END IF;
  IF NEW.effective_attribution_source='UNKNOWN' AND NOT EXISTS (SELECT 1 FROM meeting_capture_participants p WHERE p.id=NEW.effective_capture_participant_id AND p.organization_id=NEW.organization_id AND p.session_id=NEW.capture_session_id AND p.attempt_id=NEW.capture_attempt_id AND p.provider_recording_id=NEW.provider_recording_id AND p.is_unknown=true) THEN RAISE EXCEPTION 'UNKNOWN effective attribution requires deterministic UNKNOWN participant'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_segment_update_guard_trg" ON "transcription_segments";--> statement-breakpoint
CREATE TRIGGER "capture_segment_update_guard_trg" BEFORE UPDATE ON "transcription_segments" FOR EACH ROW EXECUTE FUNCTION "public"."capture_segment_update_guard"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_segment_unknown_guard_trg" ON "transcription_segments";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "capture_segment_unknown_guard_trg" AFTER INSERT OR UPDATE ON "transcription_segments" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."capture_segment_unknown_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_segment_audit_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE audit "transcription_segment_attribution_corrections"; BEGIN
  IF NEW.attribution_version IS NOT DISTINCT FROM OLD.attribution_version THEN RETURN NULL; END IF;
  SELECT * INTO audit FROM transcription_segment_attribution_corrections a WHERE a.segment_id=NEW.id AND a.organization_id=NEW.organization_id AND a.capture_session_id=NEW.capture_session_id AND a.capture_attempt_id=NEW.capture_attempt_id AND a.provider_recording_id=NEW.provider_recording_id AND a.expected_version=OLD.attribution_version AND a.resulting_version=NEW.attribution_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'capture segment correction audit is required in the same transaction'; END IF;
  IF audit.before_participant_id IS DISTINCT FROM OLD.effective_capture_participant_id OR audit.after_participant_id IS DISTINCT FROM NEW.effective_capture_participant_id OR audit.before_source::text IS DISTINCT FROM OLD.effective_attribution_source::text OR audit.after_source::text IS DISTINCT FROM NEW.effective_attribution_source::text OR audit.before_confidence IS DISTINCT FROM OLD.effective_attribution_confidence OR audit.after_confidence IS DISTINCT FROM NEW.effective_attribution_confidence THEN RAISE EXCEPTION 'capture segment correction audit does not match OLD/NEW truth'; END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_segment_audit_guard_trg" ON "transcription_segments";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "capture_segment_audit_guard_trg" AFTER UPDATE ON "transcription_segments" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."capture_segment_audit_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_append_only_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'capture history is append-only'; END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_participant_events_append_only_trg" ON "meeting_capture_participant_events";--> statement-breakpoint
CREATE TRIGGER "capture_participant_events_append_only_trg" BEFORE UPDATE OR DELETE ON "meeting_capture_participant_events" FOR EACH ROW EXECUTE FUNCTION "public"."capture_append_only_guard"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_participant_corrections_append_only_trg" ON "meeting_capture_participant_corrections";--> statement-breakpoint
CREATE TRIGGER "capture_participant_corrections_append_only_trg" BEFORE UPDATE OR DELETE ON "meeting_capture_participant_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."capture_append_only_guard"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "capture_segment_corrections_append_only_trg" ON "transcription_segment_attribution_corrections";--> statement-breakpoint
CREATE TRIGGER "capture_segment_corrections_append_only_trg" BEFORE UPDATE OR DELETE ON "transcription_segment_attribution_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."capture_append_only_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_current_revision_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.capture_revision_link_state='CURRENT_CANONICAL' AND NOT EXISTS (SELECT 1 FROM meeting_capture_transcript_revisions r WHERE r.id=NEW.capture_transcript_revision_id AND r.organization_id=NEW.organization_id AND r.session_id=NEW.capture_session_id AND r.attempt_id=NEW.capture_attempt_id AND r.provider_recording_id=NEW.provider_recording_id AND r.status='CANONICAL') THEN RAISE EXCEPTION 'current capture linkage requires a currently CANONICAL revision'; END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."capture_current_transcription_guard"() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE revision meeting_capture_transcript_revisions; BEGIN
  IF NEW.capture_revision_link_state='CURRENT_CANONICAL' THEN
    SELECT * INTO revision FROM meeting_capture_transcript_revisions r
      WHERE r.id=NEW.capture_transcript_revision_id AND r.organization_id=NEW.organization_id
        AND r.session_id=NEW.capture_session_id AND r.attempt_id=NEW.capture_attempt_id
        AND r.provider_recording_id=NEW.provider_recording_id AND r.status='CANONICAL';
    IF NOT FOUND THEN RAISE EXCEPTION 'current transcription requires a currently CANONICAL revision'; END IF;
    IF NEW.provider IS DISTINCT FROM revision.provider
       OR NEW.provider_transcript_id IS DISTINCT FROM revision.provider_transcript_id
       OR NEW.capture_content_sha256 IS DISTINCT FROM revision.content_sha256
       OR NEW.capture_content_sha256 IS DISTINCT FROM encode(sha256(convert_to(NEW.full_text,'UTF8')),'hex')
    THEN RAISE EXCEPTION 'current transcription content/provider identity must match its canonical revision'; END IF;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "transcriptions_current_revision_guard_trg" ON "transcriptions";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "transcriptions_current_revision_guard_trg" AFTER INSERT OR UPDATE ON "transcriptions" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."capture_current_transcription_guard"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "search_chunks_current_revision_guard_trg" ON "meeting_search_chunks";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "search_chunks_current_revision_guard_trg" AFTER INSERT OR UPDATE ON "meeting_search_chunks" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."capture_current_revision_guard"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."promote_capture_transcript_revision"(
  p_organization_id text,p_session_id text,p_candidate_revision_id text,p_at timestamptz,
  p_projection_id text,p_meeting_id text,p_full_text text,p_language text,p_confidence real,
  p_word_count integer,p_duration_seconds real,p_model_used text,p_provenance jsonb,
  p_ingested_at timestamptz,p_processed_at timestamptz
) RETURNS text LANGUAGE plpgsql AS $$ DECLARE old_revision meeting_capture_transcript_revisions; candidate meeting_capture_transcript_revisions; projection_id text; calculated_content_sha256 text; BEGIN
  SELECT * INTO candidate FROM meeting_capture_transcript_revisions WHERE id=p_candidate_revision_id AND organization_id=p_organization_id AND session_id=p_session_id FOR UPDATE;
  IF NOT FOUND OR candidate.status <> 'PARSED' THEN RAISE EXCEPTION 'candidate revision is not PARSED'; END IF;
  IF candidate.provider_transcript_id IS NULL THEN RAISE EXCEPTION 'canonical Recall revision requires provider transcript identity'; END IF;
  IF p_at < candidate.parsed_at THEN RAISE EXCEPTION 'canonical timestamp cannot precede candidate parse'; END IF;
  IF p_full_text IS NULL OR length(p_full_text) < 1 OR octet_length(p_full_text) > 100000000 THEN RAISE EXCEPTION 'canonical transcript content is invalid'; END IF;
  IF p_provenance IS NULL OR p_ingested_at IS NULL OR p_processed_at IS NULL THEN RAISE EXCEPTION 'canonical projection provenance and timestamps are required'; END IF;
  calculated_content_sha256 := encode(sha256(convert_to(p_full_text,'UTF8')),'hex');
  IF calculated_content_sha256 IS DISTINCT FROM candidate.content_sha256 THEN RAISE EXCEPTION 'canonical projection content does not match candidate revision'; END IF;
  SELECT * INTO old_revision FROM meeting_capture_transcript_revisions WHERE organization_id=p_organization_id AND session_id=p_session_id AND status='CANONICAL' FOR UPDATE;
  IF FOUND AND candidate.provider_revision <= old_revision.provider_revision THEN RAISE EXCEPTION 'late revision cannot become canonical'; END IF;
  IF old_revision.id IS NOT NULL AND p_at < old_revision.canonical_at THEN RAISE EXCEPTION 'canonical timestamp cannot move backwards'; END IF;
  SELECT id INTO projection_id FROM transcriptions
    WHERE organization_id=p_organization_id AND capture_session_id=p_session_id AND source='RECALL_CANONICAL' FOR UPDATE;
  IF FOUND AND (SELECT meeting_id FROM transcriptions WHERE id=projection_id) IS DISTINCT FROM p_meeting_id THEN RAISE EXCEPTION 'canonical projection meeting identity is immutable'; END IF;
  IF old_revision.id IS NOT NULL THEN
    UPDATE meeting_search_chunks SET capture_revision_link_state='HISTORICAL' WHERE capture_transcript_revision_id=old_revision.id AND organization_id=p_organization_id;
    UPDATE meeting_capture_transcript_revisions SET status='SUPERSEDED',canonical_at=NULL,superseded_at=p_at WHERE id=old_revision.id;
  END IF;
  UPDATE meeting_capture_transcript_revisions SET status='CANONICAL',canonical_at=p_at WHERE id=candidate.id;
  IF projection_id IS NOT NULL THEN
    UPDATE transcriptions SET
    full_text=p_full_text,language=p_language,confidence=p_confidence,word_count=p_word_count,
    duration_seconds=p_duration_seconds,model_used=p_model_used,provenance=p_provenance,
    ingested_at=p_ingested_at,processed_at=p_processed_at,
    source='RECALL_CANONICAL', is_canonical=true, capture_revision_link_state='CURRENT_CANONICAL',
    capture_session_id=candidate.session_id, capture_attempt_id=candidate.attempt_id,
    provider_recording_id=candidate.provider_recording_id,
    capture_transcript_revision_id=candidate.id,capture_content_sha256=calculated_content_sha256,
    provider=candidate.provider, provider_transcript_id=candidate.provider_transcript_id,
    updated_at=p_at
    WHERE id=projection_id;
  ELSE
    INSERT INTO transcriptions(
      id,full_text,language,confidence,word_count,duration_seconds,model_used,source,
      provider,provider_transcript_id,capture_session_id,capture_attempt_id,
      provider_recording_id,capture_transcript_revision_id,capture_content_sha256,
      capture_revision_link_state,provenance,is_canonical,ingested_at,processed_at,
      organization_id,meeting_id
    ) VALUES (
      p_projection_id,p_full_text,p_language,p_confidence,p_word_count,p_duration_seconds,p_model_used,
      'RECALL_CANONICAL',candidate.provider,candidate.provider_transcript_id,candidate.session_id,
      candidate.attempt_id,candidate.provider_recording_id,candidate.id,calculated_content_sha256,
      'CURRENT_CANONICAL',p_provenance,true,p_ingested_at,p_processed_at,p_organization_id,p_meeting_id
    ) RETURNING id INTO projection_id;
  END IF;
  RETURN projection_id;
END $$;--> statement-breakpoint
CREATE OR REPLACE VIEW "public"."current_capture_transcriptions" AS SELECT t.* FROM transcriptions t JOIN meeting_capture_transcript_revisions r ON r.id=t.capture_transcript_revision_id AND r.organization_id=t.organization_id AND r.session_id=t.capture_session_id AND r.attempt_id=t.capture_attempt_id AND r.provider_recording_id=t.provider_recording_id WHERE t.capture_revision_link_state='CURRENT_CANONICAL' AND r.status='CANONICAL';--> statement-breakpoint
CREATE OR REPLACE VIEW "public"."current_capture_search_chunks" AS SELECT c.* FROM meeting_search_chunks c JOIN meeting_capture_transcript_revisions r ON r.id=c.capture_transcript_revision_id AND r.organization_id=c.organization_id AND r.session_id=c.capture_session_id AND r.attempt_id=c.capture_attempt_id AND r.provider_recording_id=c.provider_recording_id WHERE c.capture_revision_link_state='CURRENT_CANONICAL' AND r.status='CANONICAL';
