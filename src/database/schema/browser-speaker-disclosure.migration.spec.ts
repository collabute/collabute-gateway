import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('0093 browser speaker disclosure publication', () => {
  const migration = readFileSync(
    resolve(process.cwd(), 'drizzle/0093_messy_dark_phoenix.sql'),
    'utf8',
  );
  const privacyPolicySha256 = 'e20239d29839f82eba6313807941fc7c89525e456acd8937d71166d008b922a1';

  it('publishes the exact participant speaker-label disclosure', () => {
    expect(migration).toContain("'BROWSER_EXTENSION'");
    expect(migration).toContain("'privacy-2026-07-browser-speakers'");
    expect(migration).toContain(`'${privacyPolicySha256}'`);
    expect(migration).toContain("'https://collabute.ai/privacy-policy'");
  });

  it('is idempotent across deploy retries', () => {
    expect(migration).toContain('ON CONFLICT ("surface", "version") DO NOTHING');
  });
});
