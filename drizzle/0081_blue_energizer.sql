ALTER TABLE "meeting_capture_attempts" ADD COLUMN IF NOT EXISTS "bot_authority_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_attempts" ADD COLUMN IF NOT EXISTS "bot_occurrence_id" text;--> statement-breakpoint
ALTER TABLE "meeting_capture_attempts" ADD COLUMN IF NOT EXISTS "bot_ownership_generation" integer;--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD COLUMN IF NOT EXISTS "bot_execution_kind" text;--> statement-breakpoint
-- 0080 intentionally recurses through durable JSON. Scalar leaf values are
-- benign and must return false rather than falling through PL/pgSQL CASE.
CREATE OR REPLACE FUNCTION public.capture_command_payload_contains_secret_key(candidate jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
  entry record;
BEGIN
  CASE jsonb_typeof(candidate)
    WHEN 'object' THEN
      FOR entry IN SELECT key, value FROM jsonb_each(candidate)
      LOOP
        IF lower(entry.key) ~ '(lease[_-]?token|ownership[_-]?token|capability|authorization|bearer|api[_-]?key|secret|password)'
          OR public.capture_command_payload_contains_secret_key(entry.value) THEN
          RETURN true;
        END IF;
      END LOOP;
    WHEN 'array' THEN
      FOR entry IN SELECT value FROM jsonb_array_elements(candidate)
      LOOP
        IF public.capture_command_payload_contains_secret_key(entry.value) THEN
          RETURN true;
        END IF;
      END LOOP;
    ELSE
      NULL;
  END CASE;
  RETURN false;
END;
$$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_attempts_session_bot_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_attempts"
      ADD CONSTRAINT "capture_attempts_session_bot_occurrence_tenant_fk"
      FOREIGN KEY ("session_id","organization_id","bot_occurrence_id") REFERENCES "public"."meeting_capture_sessions"("id","organization_id","occurrence_id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_attempts_bot_authority_fence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_attempts"
      ADD CONSTRAINT "capture_attempts_bot_authority_fence_tenant_fk"
      FOREIGN KEY ("bot_authority_id","organization_id","bot_occurrence_id","bot_ownership_generation") REFERENCES "public"."meeting_capture_bot_authorities"("id","organization_id","occurrence_id","generation") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "meeting_capture_attempts" ADD CONSTRAINT "capture_attempts_bot_authority_binding_check" CHECK (("meeting_capture_attempts"."bot_authority_id" is null and "meeting_capture_attempts"."bot_occurrence_id" is null and "meeting_capture_attempts"."bot_ownership_generation" is null) or ("meeting_capture_attempts"."bot_authority_id" is not null and "meeting_capture_attempts"."bot_occurrence_id" is not null and "meeting_capture_attempts"."bot_ownership_generation" > 0 and "meeting_capture_attempts"."provider" = 'recall'));--> statement-breakpoint
ALTER TABLE "meeting_capture_attempts" ADD CONSTRAINT "capture_attempts_provider_metadata_secret_check" CHECK ("meeting_capture_attempts"."provider_metadata" is null or not public.capture_command_payload_contains_secret_key("meeting_capture_attempts"."provider_metadata")) NOT VALID;--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD CONSTRAINT "capture_commands_bot_execution_shape_check" CHECK (("meeting_capture_commands"."bot_execution_kind" is null and "meeting_capture_commands"."bot_authority_id" is null) or ("meeting_capture_commands"."bot_execution_kind" = 'BOT_EXECUTION' and "meeting_capture_commands"."type" = 'REJOIN' and "meeting_capture_commands"."actor_kind" = 'SYSTEM' and "meeting_capture_commands"."target_kind" = 'SESSION' and "meeting_capture_commands"."session_id" is not null and "meeting_capture_commands"."calendar_event_id" is null and "meeting_capture_commands"."bot_authority_id" is not null and "meeting_capture_commands"."occurrence_id" is not null and "meeting_capture_commands"."expected_ownership_generation" > 0));--> statement-breakpoint
-- Lock order is ownership then authority everywhere. Ownership terminalization
-- already holds ownership before revoking authorities; issued-authority updates
-- do not need to re-lock ownership after they have locked the authority row.
CREATE OR REPLACE FUNCTION public.capture_bot_authority_enforce_fence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ownership record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'REVOKED' AND NEW.status <> 'REVOKED' THEN
    RAISE EXCEPTION 'capture bot authority cannot be reissued';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.organization_id <> OLD.organization_id
    OR NEW.occurrence_id <> OLD.occurrence_id
    OR NEW.ownership_id <> OLD.ownership_id
    OR NEW.generation <> OLD.generation
    OR NEW.capability_sha256 <> OLD.capability_sha256
    OR NEW.issued_at <> OLD.issued_at
    OR NEW.expires_at <> OLD.expires_at
    OR (NEW.last_used_at IS NOT NULL AND OLD.last_used_at IS NOT NULL AND NEW.last_used_at < OLD.last_used_at)
  ) THEN
    RAISE EXCEPTION 'capture bot authority binding is immutable';
  END IF;
  IF NEW.status = 'REVOKED' THEN
    IF NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'revoked capture bot authority requires revoked_at';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE already holds the authority row. Do not acquire ownership second:
  -- terminalization holds ownership and then updates this authority.
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  SELECT id, occurrence_id, generation, owner_mode, state, lease_token_sha256
    INTO ownership
    FROM public.meeting_capture_ownerships
   WHERE id = NEW.ownership_id
     AND organization_id = NEW.organization_id
   FOR UPDATE;
  IF NOT FOUND
    OR ownership.occurrence_id <> NEW.occurrence_id
    OR ownership.generation <> NEW.generation
    OR ownership.owner_mode <> 'BOT'
    OR ownership.state NOT IN ('RESERVED', 'CLAIMED', 'ACTIVE', 'RELEASING')
    OR ownership.lease_token_sha256 IS NULL
    OR ownership.lease_token_sha256 <> NEW.capability_sha256 THEN
    RAISE EXCEPTION 'capture bot authority must match a live bot ownership generation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.capture_bot_execution_command_enforce_fence()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ownership record;
  authority record;
BEGIN
  IF NEW.bot_execution_kind IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.session_id IS DISTINCT FROM OLD.session_id
    OR NEW.occurrence_id IS DISTINCT FROM OLD.occurrence_id
    OR NEW.expected_ownership_generation IS DISTINCT FROM OLD.expected_ownership_generation
    OR NEW.bot_authority_id IS DISTINCT FROM OLD.bot_authority_id
    OR NEW.bot_execution_kind IS DISTINCT FROM OLD.bot_execution_kind
    OR NEW.actor_kind IS DISTINCT FROM OLD.actor_kind
    OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
    OR NEW.type IS DISTINCT FROM OLD.type
    OR NEW.request_payload IS DISTINCT FROM OLD.request_payload
  ) THEN
    RAISE EXCEPTION 'capture bot execution command binding is immutable';
  END IF;
  -- Terminal/reconciliation writes retain their immutable lineage. Only a
  -- fresh INSERT or a new PROCESSING lease may dispatch work.
  IF TG_OP = 'UPDATE' AND NOT (
    NEW.status = 'PROCESSING'
    AND (OLD.status <> 'PROCESSING' OR NEW.lease_generation > OLD.lease_generation)
  ) THEN
    RETURN NEW;
  END IF;
  SELECT id
    INTO ownership
    FROM public.meeting_capture_ownerships
   WHERE organization_id = NEW.organization_id
     AND occurrence_id = NEW.occurrence_id
     AND generation = NEW.expected_ownership_generation
     AND owner_mode = 'BOT'
     AND bot_session_id = NEW.session_id
     AND state IN ('RESERVED', 'CLAIMED', 'ACTIVE')
     AND lease_expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'capture bot execution command must match a live bot ownership generation';
  END IF;
  SELECT id
    INTO authority
    FROM public.meeting_capture_bot_authorities
   WHERE id = NEW.bot_authority_id
     AND organization_id = NEW.organization_id
     AND occurrence_id = NEW.occurrence_id
     AND ownership_id = ownership.id
     AND generation = NEW.expected_ownership_generation
     AND status = 'ISSUED'
     AND revoked_at IS NULL
     AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'capture bot execution command must match a live bot authority generation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS capture_bot_execution_command_enforce_fence_trigger ON public.meeting_capture_commands;--> statement-breakpoint
CREATE TRIGGER capture_bot_execution_command_enforce_fence_trigger
BEFORE INSERT OR UPDATE ON public.meeting_capture_commands
FOR EACH ROW EXECUTE FUNCTION public.capture_bot_execution_command_enforce_fence();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.capture_bot_attempt_enforce_lineage()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  ownership record;
  authority record;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.bot_authority_id IS DISTINCT FROM OLD.bot_authority_id
    OR NEW.bot_occurrence_id IS DISTINCT FROM OLD.bot_occurrence_id
    OR NEW.bot_ownership_generation IS DISTINCT FROM OLD.bot_ownership_generation
  ) THEN
    RAISE EXCEPTION 'capture bot attempt authority lineage is immutable';
  END IF;
  IF NEW.bot_authority_id IS NULL THEN
    RETURN NEW;
  END IF;
  -- The attempt is immutable after creation. Later provider terminal and
  -- reconciliation updates must continue after authority revocation/expiry.
  IF TG_OP = 'UPDATE' THEN
    RETURN NEW;
  END IF;
  SELECT id
    INTO ownership
    FROM public.meeting_capture_ownerships
   WHERE organization_id = NEW.organization_id
     AND occurrence_id = NEW.bot_occurrence_id
     AND generation = NEW.bot_ownership_generation
     AND owner_mode = 'BOT'
     AND bot_session_id = NEW.session_id
     AND state IN ('RESERVED', 'CLAIMED', 'ACTIVE')
     AND lease_expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'capture bot attempt must match a live bot authority generation';
  END IF;
  SELECT id
    INTO authority
    FROM public.meeting_capture_bot_authorities
   WHERE id = NEW.bot_authority_id
     AND organization_id = NEW.organization_id
     AND occurrence_id = NEW.bot_occurrence_id
     AND ownership_id = ownership.id
     AND generation = NEW.bot_ownership_generation
     AND status = 'ISSUED'
     AND revoked_at IS NULL
     AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'capture bot attempt must match a live bot authority generation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS capture_bot_attempt_enforce_lineage_trigger ON public.meeting_capture_attempts;--> statement-breakpoint
CREATE TRIGGER capture_bot_attempt_enforce_lineage_trigger
BEFORE INSERT OR UPDATE ON public.meeting_capture_attempts
FOR EACH ROW EXECUTE FUNCTION public.capture_bot_attempt_enforce_lineage();
