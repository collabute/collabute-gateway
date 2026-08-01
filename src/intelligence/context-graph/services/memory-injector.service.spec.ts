import type { MemoryInjectionResponse } from '../interfaces/memory-injection.interface';
import { MemoryInjectorService } from './memory-injector.service';

describe('MemoryInjectorService durable memories', () => {
  it('preserves built context when durable memory retrieval fails', async () => {
    const agentMemory = {
      getForUser: jest.fn().mockRejectedValue(new Error('AgentMemory query failed')),
    };
    const agentPreferences = {
      getBehaviorPromptAddendum: jest.fn().mockResolvedValue(''),
    };
    const service = new MemoryInjectorService(
      {} as never,
      {} as never,
      {} as never,
      { isAvailable: jest.fn(() => false) } as never,
      {} as never,
      {} as never,
      agentPreferences as never,
      agentMemory as never,
      { search: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const builtResponse: MemoryInjectionResponse = {
      systemPromptAddendum: '# Existing context',
      structuredContext: { userPatterns: { averageModificationRate: 0.2 } },
      confidence: 0.8,
      sources: ['meeting_1'],
      traces: [],
    };

    const internals = service as unknown as {
      getCachedOrgContext: jest.Mock;
      getAccessibleMeetingIds: jest.Mock;
      getHandler: jest.Mock;
    };
    internals.getCachedOrgContext = jest.fn().mockResolvedValue(null);
    internals.getAccessibleMeetingIds = jest.fn().mockResolvedValue([]);
    internals.getHandler = jest.fn(() => jest.fn().mockResolvedValue(builtResponse));

    await expect(
      service.inject({
        userId: 'user_1',
        organizationId: 'org_1',
        intentType: 'chat',
      }),
    ).resolves.toEqual({
      ...builtResponse,
      memories: [],
      userContext: null,
    });
    expect(agentMemory.getForUser).toHaveBeenCalledWith('user_1', 'org_1');
  });
});

describe('MemoryInjectorService meeting-derived visibility', () => {
  function createService() {
    const graphDb = {
      isAvailable: jest.fn(() => true),
      runQuery: jest.fn().mockResolvedValue({ records: [] }),
      vectorSearchClause: jest.fn(() => 'MATCH (d:Decision) WITH d, 1.0 AS score'),
    };
    const service = new MemoryInjectorService(
      graphDb as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    return { service, graphDb };
  }

  it('limits recent meeting decisions to accessible meeting ids', async () => {
    const { service, graphDb } = createService();
    const internals = service as unknown as {
      getRecentDecisions: (
        orgId: string,
        meetingIds: string[],
        days: number,
        limit: number,
      ) => Promise<unknown[]>;
    };

    await internals.getRecentDecisions('org-1', ['meeting-visible'], 30, 5);

    expect(graphDb.runQuery).toHaveBeenCalledWith(
      expect.stringContaining('d.sourceId IN $meetingIds'),
      expect.objectContaining({ orgId: 'org-1', meetingIds: ['meeting-visible'] }),
    );
  });

  it('limits semantic meeting decisions to accessible meeting ids', async () => {
    const { service, graphDb } = createService();
    const internals = service as unknown as {
      getSemanticDecisions: (
        orgId: string,
        meetingIds: string[],
        embedding: number[],
        limit: number,
      ) => Promise<unknown[]>;
    };

    await internals.getSemanticDecisions('org-1', ['meeting-visible'], [0.1], 5);

    expect(graphDb.runQuery).toHaveBeenCalledWith(
      expect.stringContaining('d.sourceId IN $meetingIds'),
      expect.objectContaining({ orgId: 'org-1', meetingIds: ['meeting-visible'] }),
    );
  });

  it('returns topics only when discussed in accessible meetings', async () => {
    const { service, graphDb } = createService();
    const internals = service as unknown as {
      getTopTopics: (
        orgId: string,
        meetingIds: string[],
        limit: number,
        includeShortTerm?: boolean,
      ) => Promise<unknown[]>;
    };

    await internals.getTopTopics('org-1', ['meeting-visible'], 5, true);

    expect(graphDb.runQuery).toHaveBeenCalledWith(
      expect.stringContaining('m.id IN $meetingIds'),
      expect.objectContaining({ orgId: 'org-1', meetingIds: ['meeting-visible'] }),
    );
  });
});
