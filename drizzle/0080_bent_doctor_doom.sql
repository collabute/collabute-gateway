DO $$ BEGIN CREATE TYPE "public"."MeetingCaptureBotAuthorityStatus" AS ENUM('ISSUED', 'REVOKED'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_capture_bot_authorities" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"occurrence_id" text NOT NULL,
	"ownership_id" text NOT NULL,
	"generation" integer NOT NULL,
	"encrypted_capability" text NOT NULL,
	"encryption_key_id" text NOT NULL,
	"capability_sha256" text NOT NULL,
	"status" "MeetingCaptureBotAuthorityStatus" DEFAULT 'ISSUED' NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_bot_authorities_id_org_unique" UNIQUE("id","organization_id"),
	CONSTRAINT "capture_bot_authorities_command_fence_unique" UNIQUE("id","organization_id","occurrence_id","generation"),
	CONSTRAINT "capture_bot_authorities_generation_check" CHECK ("meeting_capture_bot_authorities"."generation" > 0),
	CONSTRAINT "capture_bot_authorities_key_id_check" CHECK ("meeting_capture_bot_authorities"."encryption_key_id" = btrim("meeting_capture_bot_authorities"."encryption_key_id") and "meeting_capture_bot_authorities"."encryption_key_id" ~ '^[A-Za-z0-9_-]{1,128}$'),
	CONSTRAINT "capture_bot_authorities_ciphertext_check" CHECK ("meeting_capture_bot_authorities"."encrypted_capability" ~ '^v1:[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{16,64}:[A-Za-z0-9_-]{16,64}:[A-Za-z0-9_-]+$' and length("meeting_capture_bot_authorities"."encrypted_capability") <= 20000),
	CONSTRAINT "capture_bot_authorities_capability_hash_check" CHECK ("meeting_capture_bot_authorities"."capability_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "capture_bot_authorities_lifecycle_check" CHECK (("meeting_capture_bot_authorities"."status" = 'ISSUED' and "meeting_capture_bot_authorities"."revoked_at" is null) or ("meeting_capture_bot_authorities"."status" = 'REVOKED' and "meeting_capture_bot_authorities"."revoked_at" is not null)),
	CONSTRAINT "capture_bot_authorities_timestamp_order_check" CHECK ("meeting_capture_bot_authorities"."expires_at" > "meeting_capture_bot_authorities"."issued_at" and ("meeting_capture_bot_authorities"."last_used_at" is null or "meeting_capture_bot_authorities"."last_used_at" >= "meeting_capture_bot_authorities"."issued_at") and ("meeting_capture_bot_authorities"."revoked_at" is null or "meeting_capture_bot_authorities"."revoked_at" >= "meeting_capture_bot_authorities"."issued_at"))
);
--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD COLUMN IF NOT EXISTS "bot_authority_id" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_bot_authorities_occurrence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_bot_authorities"
      ADD CONSTRAINT "capture_bot_authorities_occurrence_tenant_fk"
      FOREIGN KEY ("occurrence_id","organization_id") REFERENCES "public"."meeting_capture_occurrences"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_bot_authorities_org_fk'
  ) THEN
    ALTER TABLE "meeting_capture_bot_authorities"
      ADD CONSTRAINT "capture_bot_authorities_org_fk"
      FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_bot_authorities_ownership_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_bot_authorities"
      ADD CONSTRAINT "capture_bot_authorities_ownership_tenant_fk"
      FOREIGN KEY ("ownership_id","organization_id") REFERENCES "public"."meeting_capture_ownerships"("id","organization_id") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "capture_bot_authorities_ownership_generation_uidx" ON "meeting_capture_bot_authorities" USING btree ("organization_id","ownership_id","generation");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "capture_bot_authorities_resumable_idx" ON "meeting_capture_bot_authorities" USING btree ("organization_id","occurrence_id","generation","expires_at") WHERE "meeting_capture_bot_authorities"."status" = 'ISSUED';--> statement-breakpoint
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
  END CASE;
  RETURN false;
END;
$$;--> statement-breakpoint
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
  -- FOR UPDATE is deliberate: it serializes issuance against terminal/handoff
  -- ownership writes. A terminal transition that wins either causes this insert
  -- to fail, or waits and revokes the just-issued authority before it commits.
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
DROP TRIGGER IF EXISTS capture_bot_authority_enforce_fence_trigger ON public.meeting_capture_bot_authorities;--> statement-breakpoint
CREATE TRIGGER capture_bot_authority_enforce_fence_trigger
BEFORE INSERT OR UPDATE ON public.meeting_capture_bot_authorities
FOR EACH ROW EXECUTE FUNCTION public.capture_bot_authority_enforce_fence();--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.capture_bot_authority_revoke_on_ownership_terminal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.owner_mode = 'BOT' AND (
    NEW.owner_mode <> 'BOT'
    OR NEW.generation <> OLD.generation
    OR NEW.lease_token_sha256 IS NULL
    OR NEW.state IN ('COMPLETED', 'CANCELLED', 'EXPIRED')
  ) THEN
    UPDATE public.meeting_capture_bot_authorities
       SET status = 'REVOKED',
           revoked_at = COALESCE(revoked_at, now()),
           updated_at = now()
     WHERE organization_id = OLD.organization_id
       AND ownership_id = OLD.id
       AND generation = OLD.generation
       AND status = 'ISSUED';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS capture_bot_authority_revoke_on_ownership_terminal_trigger ON public.meeting_capture_ownerships;--> statement-breakpoint
CREATE TRIGGER capture_bot_authority_revoke_on_ownership_terminal_trigger
AFTER UPDATE OF owner_mode, generation, lease_token_sha256, state ON public.meeting_capture_ownerships
FOR EACH ROW EXECUTE FUNCTION public.capture_bot_authority_revoke_on_ownership_terminal();--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'capture_commands_bot_authority_fence_tenant_fk'
  ) THEN
    ALTER TABLE "meeting_capture_commands"
      ADD CONSTRAINT "capture_commands_bot_authority_fence_tenant_fk"
      FOREIGN KEY ("bot_authority_id","organization_id","occurrence_id","expected_ownership_generation") REFERENCES "public"."meeting_capture_bot_authorities"("id","organization_id","occurrence_id","generation") ON DELETE restrict ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD CONSTRAINT "capture_commands_bot_authority_fence_check" CHECK ("meeting_capture_commands"."bot_authority_id" is null or ("meeting_capture_commands"."occurrence_id" is not null and "meeting_capture_commands"."expected_ownership_generation" > 0 and "meeting_capture_commands"."actor_kind" = 'SYSTEM' and "meeting_capture_commands"."target_kind" <> 'GLOBAL'));--> statement-breakpoint
ALTER TABLE "meeting_capture_commands" ADD CONSTRAINT "capture_commands_payload_secret_check" CHECK (not public.capture_command_payload_contains_secret_key("meeting_capture_commands"."request_payload")) NOT VALID;
