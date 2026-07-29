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
