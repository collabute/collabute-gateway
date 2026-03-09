DO $$
BEGIN
 IF NOT EXISTS (
  SELECT 1
  FROM pg_constraint
  WHERE conname = 'meetings_organization_external_id_unique'
 ) THEN
  ALTER TABLE "meetings"
  ADD CONSTRAINT "meetings_organization_external_id_unique"
  UNIQUE("organization_id","external_id");
 END IF;
END
$$;
