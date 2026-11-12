import { AgentMemoryRouterService } from './agent-memory-router.service';

const request = {
  userId: 'user_1',
  organizationId: 'org_1',
  conversationId: 'chat_1',
  memories: [],
};

function setup() {
  const userMemory = {
    storeAgentMemories: jest.fn().mockResolvedValue(2),
    getForInjection: jest.fn().mockResolvedValue({
      memories: [{ id: 'pg_1' }],
      index: { entries: [], text: '', total: 0, truncated: false },
    }),
    forgetConversation: jest.fn().mockResolvedValue(3),
  };
  const router = new AgentMemoryRouterService(userMemory as never);
  return { router, userMemory };
}

const forget = { userId: 'user_1', organizationId: 'org_1', conversationId: 'c' };

describe('AgentMemoryRouterService', () => {
  it('stores and reads memories in Postgres', async () => {
    const { router, userMemory } = setup();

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
    expect(userMemory.storeAgentMemories).toHaveBeenCalledWith(request);
    expect(userMemory.getForInjection).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'tea',
      purpose: 'background',
    });
  });

  it('forgets a chat in Postgres', async () => {
    const { router, userMemory } = setup();

    await expect(router.forgetConversation(forget)).resolves.toEqual({
      memories: 3,
      traces: 0,
    });
    expect(userMemory.forgetConversation).toHaveBeenCalledWith('user_1', 'c');
  });

  it('fails when the Postgres delete fails, so the chat is kept', async () => {
    const { router, userMemory } = setup();
    userMemory.forgetConversation.mockRejectedValue(new Error('pg down'));

    await expect(router.forgetConversation(forget)).rejects.toThrow('pg down');
  });
});
