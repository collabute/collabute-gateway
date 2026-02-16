-- Add primary_domain for domain-based org matching (auto-join users with same email domain)
ALTER TABLE "organization" ADD COLUMN IF NOT EXISTS "primary_domain" text;

CREATE INDEX IF NOT EXISTS "organization_primary_domain_idx" ON "organization" ("primary_domain");

-- Backfill: set primary_domain from first member's email domain for existing orgs
UPDATE "organization" o
SET "primary_domain" = LOWER(SPLIT_PART(sub."email", '@', 2))
FROM (
  SELECT DISTINCT ON (m."organization_id")
    m."organization_id",
    u."email"
  FROM "member" m
  JOIN "user" u ON u."id" = m."user_id"
  WHERE u."email" LIKE '%@%.%'
  ORDER BY m."organization_id", m."created_at" ASC
) sub
WHERE o."id" = sub."organization_id"
  AND o."primary_domain" IS NULL;
