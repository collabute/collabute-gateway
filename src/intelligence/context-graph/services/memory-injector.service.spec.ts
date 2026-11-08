import type { MemoryInjectionResponse } from '../interfaces/memory-injection.interface';
import { MemoryInjectorService } from './memory-injector.service';

describe('MemoryInjectorService durable memories', () => {
  it('preserves built context when durable memory retrieval fails', async () => {
    // A graph-backed intent: chat and qa no longer build graph context.
    const memoryRouter = {
      getForInjection: jest.fn().mockRejectedValue(new Error('AgentMemory query failed')),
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
      memoryRouter as never,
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
        intentType: 'triage',
      }),
    ).resolves.toEqual({
      ...builtResponse,
      memories: [],
      userContext: null,
    });
    expect(memoryRouter.getForInjection).not.toHaveBeenCalled();
  });

  it('builds chat and qa context without the graph or an embedding', async () => {
    const memoryRouter = {
      getForInjection: jest.fn().mockRejectedValue(new Error('AgentMemory query failed')),
    };
    const embeddingService = { isAvailable: jest.fn(() => true), embed: jest.fn() };
    const service = new MemoryInjectorService(
      {} as never,
      {} as never,
      {} as never,
      embeddingService as never,
      {} as never,
      {} as never,
      { getBehaviorPromptAddendum: jest.fn().mockResolvedValue('') } as never,
      memoryRouter as never,
      { search: jest.fn().mockResolvedValue([]) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = service as unknown as {
      getCachedOrgContext: jest.Mock;
      getAccessibleMeetingIds: jest.Mock;
      getHandler: jest.Mock;
    };
    internals.getCachedOrgContext = jest.fn().mockResolvedValue(null);
    internals.getAccessibleMeetingIds = jest.fn();
    internals.getHandler = jest.fn();

    for (const intentType of ['chat', 'qa'] as const) {
      const result = await service.inject({
        userId: 'user_1',
        organizationId: 'org_1',
        intentType,
        query: 'what did we decide?',
      });
      expect(result.memories).toEqual([]);
      expect(result.systemPromptAddendum).toBe('');
    }
    expect(internals.getHandler).not.toHaveBeenCalled();
    expect(internals.getAccessibleMeetingIds).not.toHaveBeenCalled();
    expect(embeddingService.embed).not.toHaveBeenCalled();
  });
});

describe('MemoryInjectorService with the Postgres memory store', () => {
  const memory = {
    id: 'mem_1',
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'preference' as const,
    content: 'Prefers short answers',
    source: 'conversation' as const,
    confidence: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
    lastReferencedAt: '2026-10-29T00:00:00.000Z',
  };
  const memoryIndex = {
    entries: [
      { name: 'prefers-short-answers', description: 'Prefers short answers', type: 'preference' },
    ],
    text: '- prefers-short-answers (preference): Prefers short answers',
    total: 1,
    truncated: false,
  };

  function createService(handler: jest.Mock) {
    const memoryRouter = {
      getForInjection: jest.fn().mockResolvedValue({ memories: [memory], memoryIndex }),
    };
    const service = new MemoryInjectorService(
      {} as never,
      {} as never,
      {} as never,
      { isAvailable: jest.fn(() => false) } as never,
      {} as never,
      {} as never,
      { getBehaviorPromptAddendum: jest.fn().mockResolvedValue('') } as never,
      memoryRouter as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const internals = service as unknown as {
      getCachedOrgContext: jest.Mock;
      getAccessibleMeetingIds: jest.Mock;
      getHandler: jest.Mock;
    };
    internals.getCachedOrgContext = jest.fn().mockResolvedValue(null);
    internals.getAccessibleMeetingIds = jest.fn().mockResolvedValue([]);
    internals.getHandler = jest.fn(() => handler);
    return { service, memoryRouter };
  }

  it('returns ranked memories and the memory index for chat', async () => {
    const { service, memoryRouter } = createService(
      jest.fn().mockResolvedValue({
        systemPromptAddendum: '# Context',
        structuredContext: {},
        confidence: 0.5,
        sources: [],
        traces: [],
      }),
    );

    const result = await service.inject({
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'chat',
      query: 'how should you answer?',
    });

    expect(memoryRouter.getForInjection).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'how should you answer?',
    });
    expect(result.memories).toEqual([memory]);
    expect(result.memoryIndex).toEqual(memoryIndex);
    // Chat skips the graph handler, so only the memories make the addendum.
    expect(result.systemPromptAddendum).toBe('Remembered about this user:\n- Prefers short answers');
  });

  it('passes a background purpose through so the read does not mark memories used', async () => {
    const { service, memoryRouter } = createService(
      jest.fn().mockResolvedValue({
        systemPromptAddendum: '',
        structuredContext: {},
        confidence: 0,
        sources: [],
        traces: [],
      }),
    );

    await service.inject({
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'qa',
      query: 'Acme acme.com',
      purpose: 'background',
    });

    expect(memoryRouter.getForInjection).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'Acme acme.com',
      purpose: 'background',
    });
  });

  it('keeps the memories when the graph context fails', async () => {
    const { service } = createService(jest.fn().mockRejectedValue(new Error('Memgraph down')));

    const result = await service.inject({
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'qa',
    });

    expect(result.memories).toEqual([memory]);
    expect(result.memoryIndex).toEqual(memoryIndex);
    expect(result.systemPromptAddendum).toContain('Prefers short answers');
  });

  it('does not load memories for other intents', async () => {
    const { service, memoryRouter } = createService(
      jest.fn().mockResolvedValue({
        systemPromptAddendum: '',
        structuredContext: {},
        confidence: 0,
        sources: [],
        traces: [],
      }),
    );

    const result = await service.inject({
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'summary',
    });

    expect(memoryRouter.getForInjection).not.toHaveBeenCalled();
    expect(result.memoryIndex).toBeUndefined();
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
