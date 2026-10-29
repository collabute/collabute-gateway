import { MemoryStoreBackendService } from '@/intelligence/user-memory/memory-store-backend.service';
import {
  AgentMemoryRouterService,
  MEMGRAPH_FORGET_TIMEOUT_MS,
} from './agent-memory-router.service';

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

const forget = { userId: 'user_1', organizationId: 'org_1', conversationId: 'c' };

describe('AgentMemoryRouterService', () => {
  it('uses the Memgraph AgentMemory nodes by default for this release', async () => {
    const { router, userMemory, agentMemory } = setup(undefined);

    await expect(router.store(request)).resolves.toBe(1);
    await expect(
      router.getForInjection({ userId: 'user_1', organizationId: 'org_1' }),
    ).resolves.toEqual({ memories: [{ id: 'mg_1' }] });
    expect(router.usesPostgres()).toBe(false);
    expect(userMemory.storeAgentMemories).not.toHaveBeenCalled();
    expect(agentMemory.getForUser).toHaveBeenCalledWith('user_1', 'org_1');
  });

  it('uses Postgres with MEMORY_STORE_BACKEND=postgres', async () => {
    const { router, userMemory, agentMemory, config } = setup('postgres');

    await expect(router.store(request)).resolves.toBe(2);
    await expect(
      router.getForInjection({
        userId: 'user_1',
        organizationId: 'org_1',
        query: 'tea',
        purpose: 'background',
      }),
    ).resolves.toEqual({
      memories: [{ id: 'pg_1' }],
      memoryIndex: { entries: [], text: '', total: 0, truncated: false },
    });
    expect(config.get).toHaveBeenCalledWith('MEMORY_STORE_BACKEND');
    expect(userMemory.getForInjection).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'tea',
      purpose: 'background',
    });
    expect(agentMemory.store).not.toHaveBeenCalled();
    expect(agentMemory.getForUser).not.toHaveBeenCalled();
  });

  it.each([
    ['memgraph', { memories: 4, traces: 5 }],
    ['postgres', { memories: 3, traces: 5 }],
  ])('on %s, forgets a chat in Postgres and in Memgraph', async (backend, expected) => {
    const { router, userMemory, agentMemory } = setup(backend);

    await expect(router.forgetConversation(forget)).resolves.toEqual(expected);
    expect(userMemory.forgetConversation).toHaveBeenCalledWith('user_1', 'c');
    expect(agentMemory.forgetConversation).toHaveBeenCalledWith(forget);
  });

  it.each(['memgraph', 'postgres'])(
    'on %s, skips Memgraph only when it is not configured',
    async (backend) => {
      const { router, userMemory, agentMemory } = setup(backend, false);

      await expect(router.forgetConversation(forget)).resolves.toEqual({
        memories: 3,
        traces: 0,
      });
      expect(userMemory.forgetConversation).toHaveBeenCalledWith('user_1', 'c');
      expect(agentMemory.forgetConversation).not.toHaveBeenCalled();
    },
  );

  it.each(['memgraph', 'postgres'])(
    'on %s, fails when configured Memgraph errors, so the chat is kept',
    async (backend) => {
      const { router, agentMemory } = setup(backend);
      agentMemory.forgetConversation.mockRejectedValue(new Error('bolt connection refused'));

      await expect(router.forgetConversation(forget)).rejects.toThrow('bolt connection refused');
    },
  );

  it('fails when the Memgraph delete times out', async () => {
    jest.useFakeTimers();
    try {
      const { router, agentMemory } = setup('postgres');
      agentMemory.forgetConversation.mockReturnValue(new Promise(() => undefined));

      const result = router.forgetConversation(forget);
      const settled = expect(result).rejects.toThrow(
        `timed out after ${MEMGRAPH_FORGET_TIMEOUT_MS} ms`,
      );
      await jest.advanceTimersByTimeAsync(MEMGRAPH_FORGET_TIMEOUT_MS);
      await settled;
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails when the Postgres delete fails, before touching Memgraph', async () => {
    const { router, userMemory, agentMemory } = setup('memgraph');
    userMemory.forgetConversation.mockRejectedValue(new Error('pg down'));

    await expect(router.forgetConversation(forget)).rejects.toThrow('pg down');
    expect(agentMemory.forgetConversation).not.toHaveBeenCalled();
  });
});
