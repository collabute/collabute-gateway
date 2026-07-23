import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const teamsTables = [
  'teams_channel_monitors',
  'teams_channels',
  'teams_identities',
  'teams_message_buffer',
  'teams_message_threads',
  'teams_proactive_followups',
  'teams_proactive_markers',
  'teams_suggestions',
  'teams_tenants',
] as const;

describe('0092 Microsoft Teams schema migration', () => {
  const migration = readFileSync(
    resolve(process.cwd(), 'drizzle/0092_pretty_gamma_corps.sql'),
    'utf8',
  );

  it('creates every Teams table through retry-safe statements', () => {
    for (const table of teamsTables) {
      expect(migration).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }

    expect(migration.match(/CREATE TABLE IF NOT EXISTS "teams_/g)).toHaveLength(
      teamsTables.length,
    );
  });

  it('preserves the tenant uniqueness and status-query indexes', () => {
    expect(migration).toContain(
      'CONSTRAINT "teams_tenants_organization_id_unique" UNIQUE("organization_id")',
    );
    expect(migration).toContain(
      'CONSTRAINT "teams_tenants_tenant_id_unique" UNIQUE("tenant_id")',
    );
    expect(migration).toContain(
      'CREATE INDEX IF NOT EXISTS "teams_tenants_tenant_id_idx"',
    );
  });

  it('is additive and contains no destructive statements', () => {
    expect(migration).not.toMatch(/\b(?:DROP|TRUNCATE|DELETE)\b/i);
  });
});
