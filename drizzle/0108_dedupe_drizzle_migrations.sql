-- migration-doctor: allow-destructive
-- Repair: two replicas ran the migrator concurrently (the advisory lock was taken
-- through a transaction pooler, which does not make it exclusive) and recorded
-- 0106/0107 twice. Keep the earliest row per created_at so the migration guard
-- stops rejecting the ledger. Idempotent: a clean ledger deletes nothing.
DELETE FROM "public"."__drizzle_migrations" AS duplicate
USING "public"."__drizzle_migrations" AS original
WHERE duplicate."created_at" = original."created_at"
  AND duplicate."id" > original."id";
