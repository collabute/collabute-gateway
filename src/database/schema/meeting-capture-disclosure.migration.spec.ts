import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('0084 server-owned capture disclosure migration', () => {
  const migration = readFileSync(
    resolve(process.cwd(), 'drizzle/0084_opposite_nemesis.sql'),
    'utf8',
  );

  it('normalizes every legacy revoked receipt before adding the lifecycle check', () => {
    const update = migration.indexOf('UPDATE "meeting_capture_consent_receipts"');
    const check = migration.indexOf('capture_consents_receipt_lifecycle_check');

    expect(update).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(update);
    expect(migration.slice(update, check)).toContain('WHERE "action" = \'REVOKED\'');
    expect(migration.slice(update, check)).toContain(
      '"revoked_at" = COALESCE("revoked_at", now())',
    );
    expect(migration.slice(update, check)).toContain(
      '"action" = \'GRANTED\' AND "disclosure_id" IS NULL',
    );
  });
});
