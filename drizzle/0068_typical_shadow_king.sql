-- Dedupe before constraining: heuristic user-matching could map two Collabute
-- users to the same provider identity on one connection. Keep the most
-- recently updated mapping (ties broken by larger id) and drop the rest.
DELETE FROM "provider_user_mappings" a
USING "provider_user_mappings" b
WHERE a."connection_id" = b."connection_id"
  AND a."provider_user_id" = b."provider_user_id"
  AND a."id" <> b."id"
  AND (a."updated_at" < b."updated_at"
    OR (a."updated_at" = b."updated_at" AND a."id" < b."id"));--> statement-breakpoint
ALTER TABLE "provider_user_mappings" ADD CONSTRAINT "provider_user_mappings_connection_provider_user" UNIQUE("connection_id","provider_user_id");
