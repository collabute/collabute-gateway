import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Tables some services own are not declared in this schema index (for example
 * meeting-service's meeting_shares share links), so drizzle-kit can't see
 * them and will happily generate a CREATE TABLE IF NOT EXISTS for a new table
 * with the same name. In production that statement is skipped and the
 * migration goes on to alter a table of a different shape.
 *
 * Every table name may be created by one migration only. The names below were
 * created twice on purpose, long ago (a hand-written migration later
 * reconciled by drizzle), and are the only exceptions.
 */
const KNOWN_REDECLARED_TABLES = new Set([
  'vercel_installations',
  'vercel_pending_links',
  'agent_access_tokens',
  'agent_write_proposals',
  'mcp_audit_logs',
  'mcp_oauth_device_codes',
  'mcp_oauth_refresh_tokens',
  'mcp_oauth_grants',
  'mcp_oauth_auth_codes',
  'mcp_oauth_access_tokens',
  'website_signup_records',
  'meeting_search_chunks',
  'morning_briefings',
  'proactive_decks',
  'microsoft_oauth_states',
  'meeting_prep_reports',
]);

const CREATE_TABLE = /CREATE TABLE (?:IF NOT EXISTS )?"(?:public"\.")?([a-z0-9_]+)"/g;

function createdTablesByMigration(): Map<string, string[]> {
  const drizzleDir = resolve(process.cwd(), 'drizzle');
  const journal = JSON.parse(readFileSync(resolve(drizzleDir, 'meta/_journal.json'), 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  const byTable = new Map<string, string[]>();
  for (const { tag } of journal.entries) {
    const sql = readFileSync(resolve(drizzleDir, `${tag}.sql`), 'utf8');
    for (const match of sql.matchAll(CREATE_TABLE)) {
      byTable.set(match[1], [...(byTable.get(match[1]) ?? []), tag]);
    }
  }
  return byTable;
}

describe('migration table names', () => {
  it('creates each new table in one migration only', () => {
    const duplicates = [...createdTablesByMigration()]
      .filter(([table, tags]) => tags.length > 1 && !KNOWN_REDECLARED_TABLES.has(table))
      .map(([table, tags]) => `${table}: ${tags.join(', ')}`);

    expect(duplicates).toEqual([]);
  });

  it('keeps the meeting trail share log apart from the share-link table', () => {
    const tables = createdTablesByMigration();
    expect(tables.get('meeting_shares')).toEqual(['0012_add_meeting_shares_updated_at']);
    expect(tables.get('meeting_share_events')).toEqual(['0121_meeting_trail_links']);
  });
});
