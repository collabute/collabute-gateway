import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { TopicIntelligenceService } from './topic-intelligence.service';

const dialect = new PgDialect();

describe('TopicIntelligenceService', () => {
  it('limits topics to meetings the user created or attended when given a user', async () => {
    const execute = jest.fn().mockResolvedValue({ rows: [] });
    const service = new TopicIntelligenceService({ db: { execute } } as never);

    await service.getTopicClusters('org_1', { userId: 'user_1' });

    const query = dialect.sqlToQuery(execute.mock.calls[0][0] as SQL);
    expect(query.sql).toContain('m.created_by =');
    expect(query.sql).toContain('mp.matched_user_id =');
    expect(query.params).toEqual(expect.arrayContaining(['org_1', 'user_1']));
  });

  it('groups meetings and decisions per topic', async () => {
    const execute = jest.fn().mockResolvedValue({
      rows: [
        {
          name: 'Pricing',
          description: 'Plans',
          meeting_count: '2',
          meetings: [
            { id: 'm1', title: 'A', date: '2026-11-01T10:00:00Z' },
            { id: 'm2', title: 'B', date: '2026-11-05T10:00:00Z' },
          ],
          decisions: [{ id: 'd1', title: 'Raise Pro', status: 'active' }],
        },
      ],
    });
    const service = new TopicIntelligenceService({ db: { execute } } as never);

    const [cluster] = await service.getTopicClusters('org_1');

    expect(cluster).toEqual(expect.objectContaining({ meetingCount: 2 }));
  });

  it('returns no topics when the query fails', async () => {
    const service = new TopicIntelligenceService({
      db: { execute: jest.fn().mockRejectedValue(new Error('pg down')) },
    } as never);

    await expect(service.getTopicClusters('org_1')).resolves.toEqual([]);
  });
});
