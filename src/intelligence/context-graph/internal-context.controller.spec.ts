import { HttpException } from '@nestjs/common';
import { InternalContextController } from './internal-context.controller';

const KEY = 'internal-key';

function createController() {
  const memoryInjector = {
    inject: jest.fn().mockResolvedValue({
      systemPromptAddendum: '',
      structuredContext: {},
      confidence: 0,
      sources: [],
      traces: [],
      memories: [],
      userContext: null,
      memoryIndex: { entries: [], text: '', total: 0, truncated: false },
    }),
  };
  const agentMemory = {
    store: jest.fn().mockResolvedValue(1),
    forgetConversation: jest.fn().mockResolvedValue({ memories: 2, traces: 0 }),
  };
  const controller = new InternalContextController(
    { get: jest.fn(() => KEY) } as never,
    {} as never,
    {} as never,
    memoryInjector as never,
    agentMemory as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { controller, memoryInjector, agentMemory };
}

const memory = {
  id: 'mem_1',
  userId: 'user_1',
  organizationId: 'org_1',
  type: 'fact',
  content: 'Works at Acme',
  source: 'conversation',
  confidence: 0.8,
  createdAt: '2026-10-29T12:00:00.000Z',
  lastReferencedAt: '2026-10-29T12:00:00.000Z',
};

describe('InternalContextController memory endpoints', () => {
  it('stores extracted memories through the configured memory store', async () => {
    const { controller, agentMemory } = createController();

    await expect(
      controller.storeAgentMemories(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'chat_1',
        memories: [memory],
      }),
    ).resolves.toEqual({ success: true, stored: 1 });
    expect(agentMemory.store).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user_1', conversationId: 'chat_1' }),
    );
  });

  it('rejects memories that belong to another user', async () => {
    const { controller, agentMemory } = createController();

    await expect(
      controller.storeAgentMemories(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        memories: [{ ...memory, userId: 'user_2' }],
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(agentMemory.store).not.toHaveBeenCalled();
  });

  it('forgets a conversation and keeps the response shape', async () => {
    const { controller, agentMemory } = createController();

    await expect(
      controller.forgetConversation(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'chat_1',
      }),
    ).resolves.toEqual({ success: true, memories: 2, traces: 0 });
    expect(agentMemory.forgetConversation).toHaveBeenCalledWith({
      userId: 'user_1',
      organizationId: 'org_1',
      conversationId: 'chat_1',
    });
  });

  it('passes the memory index through on injection', async () => {
    const { controller } = createController();

    const result = await controller.getMemory(KEY, {
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'chat',
    });

    expect(result.memoryIndex).toEqual({ entries: [], text: '', total: 0, truncated: false });
  });

  it('answers 503 when forgetting fails, so meeting-service keeps the chat', async () => {
    const { controller, agentMemory } = createController();
    agentMemory.forgetConversation.mockRejectedValue(new Error('Memgraph timed out'));

    await expect(
      controller.forgetConversation(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'chat_1',
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('accepts a background purpose and rejects unknown ones', async () => {
    const { controller, memoryInjector } = createController();

    await controller.getMemory(KEY, {
      userId: 'user_1',
      organizationId: 'org_1',
      intentType: 'qa',
      purpose: 'background',
    });
    expect(memoryInjector.inject).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'background' }),
    );
    await expect(
      controller.getMemory(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        intentType: 'qa',
        purpose: 'sometimes' as never,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('requires the internal key', async () => {
    const { controller } = createController();

    await expect(
      controller.forgetConversation('wrong', {
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'chat_1',
      }),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
