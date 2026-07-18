import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('0085 capture disclosure publication migration', () => {
  const migration = readFileSync(
    resolve(process.cwd(), 'drizzle/0085_publish_capture_disclosures.sql'),
    'utf8',
  );
  const privacyPolicySha256 = 'aedd4426087bc626312fc0c04ff9a7cfc861588e0c63cb23b8572b8f78ca1664';

  it('publishes the exact current disclosure for both trusted capture surfaces', () => {
    expect(migration.match(/'WEB'/g)).toHaveLength(1);
    expect(migration.match(/'DESKTOP'/g)).toHaveLength(1);
    expect(migration.match(new RegExp(privacyPolicySha256, 'g'))).toHaveLength(2);
    expect(migration.match(/'https:\/\/collabute\.ai\/privacy-policy'/g)).toHaveLength(2);
  });

  it('is safe when environments already contain the published version', () => {
    expect(migration).toContain('ON CONFLICT ("surface", "version") DO NOTHING');
  });
});
