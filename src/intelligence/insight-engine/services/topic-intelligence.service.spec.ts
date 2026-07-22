import { TopicIntelligenceService } from './topic-intelligence.service';

describe('TopicIntelligenceService', () => {
  it('binds the user before applying the attended-meeting pattern', async () => {
    const runQuery = jest.fn().mockResolvedValue({ records: [] });
    const service = new TopicIntelligenceService({
      isAvailable: () => true,
      runQuery,
    } as never);

    await service.getTopicClusters('org_1', { userId: 'user_1' });

    const [query, params] = runQuery.mock.calls[0] as [string, Record<string, unknown>];
    expect(query).toContain(
      'MATCH (user:User {id: $userId})-[:ATTENDED]->(m:Meeting {organizationId: $orgId})',
    );
    expect(query).not.toContain('AND (user:User');
    expect(params.userId).toBe('user_1');
  });
});
