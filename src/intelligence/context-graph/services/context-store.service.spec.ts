import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { ContextStoreService } from './context-store.service';

const dialect = new PgDialect();
const access = { userId: 'user_1', organizationId: 'org_1' };

function setup(rows: Record<string, unknown>[] = []) {
  const execute = jest.fn().mockResolvedValue({ rows });
  const store = new ContextStoreService({ db: { execute } } as never);
  const lastQuery = () => dialect.sqlToQuery(execute.mock.calls.at(-1)[0] as SQL);
  return { store, execute, lastQuery };
}

describe('ContextStoreService meeting visibility', () => {
  it('limits recent meeting decisions to meetings the user can see', async () => {
    const { store, lastQuery } = setup();
    await store.recentDecisions({ access, days: 30, limit: 5 });

    const query = lastQuery();
    expect(query.sql).toContain("d.source_type in ('slack', 'manual')");
    expect(query.sql).toContain('meeting_participants');
    expect(query.sql).toContain('meeting_internal_shares');
    expect(query.params).toEqual(expect.arrayContaining(['org_1', 'user_1']));
  });

  it('limits semantic decisions to meetings the user can see', async () => {
    const { store, lastQuery } = setup();
    await store.semanticDecisions({ access, embedding: [0.1, 0.2], limit: 5 });

    const query = lastQuery();
    expect(query.sql).toContain('meeting_participants');
    expect(query.sql).toContain('<=>');
    expect(query.params).toEqual(expect.arrayContaining(['[0.1,0.2]', 'user_1']));
  });

  it('counts topics only from meetings the user can see', async () => {
    const { store, lastQuery } = setup([{ id: 't1', name: 'Pricing', mentions: '3' }]);
    const topics = await store.topTopics({ access, limit: 5 });

    expect(lastQuery().sql).toContain('meeting_participants');
    expect(topics).toEqual([
      expect.objectContaining({ id: 't1', name: 'Pricing', mentionCount: 3 }),
    ]);
  });

  it('limits attended-only topics to meetings the user created or joined', async () => {
    const { store, lastQuery } = setup();
    await store.topTopics({ access, limit: 5, attendedOnly: true });

    const query = lastQuery();
    expect(query.sql).toContain('meetings.created_by =');
    expect(query.sql).not.toContain('organization_settings');
  });

  it('maps decision rows', async () => {
    const { store } = setup([
      {
        id: 'd1',
        title: 'Ship',
        description: '',
        decision_type: 'release',
        confidence: 0.8,
        status: 'ACTIVE',
        made_at: new Date('2026-11-10T10:00:00Z'),
        source_type: 'meeting',
        source_id: 'm1',
      },
    ]);

    await expect(store.recentDecisions({ access, limit: 5 })).resolves.toEqual([
      expect.objectContaining({
        id: 'd1',
        confidence: 0.8,
        madeAt: '2026-11-10T10:00:00.000Z',
        sourceId: 'm1',
      }),
    ]);
  });
});

describe('ContextStoreService held meetings and user-scoped decisions', () => {
  it('leaves upcoming meetings out of recent meetings', async () => {
    const { store, lastQuery } = setup();
    await store.recentMeetings({ access, limit: 5 });
    expect(lastQuery().sql).toContain(
      "<= now() and meetings.status in ('PROCESSING', 'TRANSCRIPT_READY', 'COMPLETED')",
    );
  });

  it('filters org decisions to what the user can see only when given a user', async () => {
    const { store, lastQuery } = setup();
    await store.organizationDecisions({ organizationId: 'org_1', limit: 5 });
    expect(lastQuery().sql).not.toContain('meeting_participants');
    await store.organizationDecisions({ organizationId: 'org_1', userId: 'user_1', limit: 5 });
    expect(lastQuery().sql).toContain('meeting_participants');
    expect(lastQuery().params).toContain('user_1');
  });
});
