import { MemoryStoreBackendService } from '@/intelligence/user-memory/memory-store-backend.service';
import { AgentMemoryRouterService } from './agent-memory-router.service';

const request = {
  userId: 'user_1',
  organizationId: 'org_1',
  conversationId: 'chat_1',
  memories: [],
};

function setup(backend: string | undefined, graphAvailable = true) {
  const config = { get: jest.fn(() => backend) };
  const userMemory = {
    storeAgentMemories: jest.fn().mockResolvedValue(2),
    getForInjection: jest.fn().mockResolvedValue({
      memories: [{ id: 'pg_1' }],
      index: { entries: [], text: '', total: 0, truncated: false },
    }),
    forgetConversation: jest.fn().mockResolvedValue(3),
  };
  const agentMemory = {
    store: jest.fn().mockResolvedValue(1),
    getForUser: jest.fn().mockResolvedValue([{ id: 'mg_1' }]),
    forgetConversation: jest.fn().mockResolvedValue({ memories: 4, traces: 5 }),
  };
  const graphDb = { isAvailable: jest.fn(() => graphAvailable) };
  const router = new AgentMemoryRouterService(
    new MemoryStoreBackendService(config as never),
    userMemory as never,
    agentMemory as never,
    graphDb as never,
  );
  return { router, userMemory, agentMemory, config };
}

describe('AgentMemoryRouterService', () => {
  it('uses Postgres by default', async () => {
    const { router, userMemory, agentMemory } = setup(undefined);

    await expect(router.store(request)).resolves.toBe(2);
    await expect(
      router.getForInjection({ userId: 'user_1', organizationId: 'org_1', query: 'tea' }),
    ).resolves.toEqual({
      memories: [{ id: 'pg_1' }],
      memoryIndex: { entries: [], text: '', total: 0, truncated: false },
    });
    expect(userMemory.getForInjection).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'tea',
    });
    expect(agentMemory.store).not.toHaveBeenCalled();
    expect(agentMemory.getForUser).not.toHaveBeenCalled();
  });

  it('uses the Memgraph AgentMemory nodes with MEMORY_STORE_BACKEND=memgraph', async () => {
    const { router, userMemory, agentMemory, config } = setup('memgraph');

    await expect(router.store(request)).resolves.toBe(1);
    await expect(
      router.getForInjection({ userId: 'user_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ memories: [{ id: 'mg_1' }] });
    await expect(
      router.forgetConversation({ userId: 'user_1', organizationId: 'org_1', conversationId: 'c' }),
    ).resolves.toEqual({ memories: 4, traces: 5 });
    expect(config.get).toHaveBeenCalledWith('MEMORY_STORE_BACKEND');
    expect(agentMemory.store).toHaveBeenCalledWith(request);
    expect(agentMemory.getForUser).toHaveBeenCalledWith('user_1', 'org_1');
    expect(userMemory.storeAgentMemories).not.toHaveBeenCalled();
    expect(userMemory.forgetConversation).not.toHaveBeenCalled();
  });

  it('on Postgres, forgets a chat in Postgres and clears its traces from Memgraph too', async () => {
    const { router, userMemory, agentMemory } = setup('postgres');

    await expect(
      router.forgetConversation({ userId: 'user_1', organizationId: 'org_1', conversationId: 'c' }),
    ).resolves.toEqual({ memories: 3, traces: 5 });
    expect(userMemory.forgetConversation).toHaveBeenCalledWith('user_1', 'c');
    expect(agentMemory.forgetConversation).toHaveBeenCalled();
  });

  it('on Postgres, does not fail chat deletion when Memgraph is down or errors', async () => {
    const down = setup('postgres', false);
    await expect(
      down.router.forgetConversation({
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'c',
      }),
    ).resolves.toEqual({ memories: 3, traces: 0 });
    expect(down.agentMemory.forgetConversation).not.toHaveBeenCalled();

    const failing = setup('postgres');
    failing.agentMemory.forgetConversation.mockRejectedValue(new Error('bolt timeout'));
    await expect(
      failing.router.forgetConversation({
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'c',
      }),
    ).resolves.toEqual({ memories: 3, traces: 0 });
  });
});
