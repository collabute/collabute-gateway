import { HttpException, Logger } from '@nestjs/common';
import { UserMemoryService } from '@/intelligence/user-memory/user-memory.service';
import {
  BASE_VECTOR,
  FakeMemoryEmbedder,
  vectorAt,
} from '../../../test/mocks/memory-embedder.fake';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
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

describe('InternalContextController memory search', () => {
  // The endpoint over the real service, with in-memory storage and embeddings.
  async function searchController() {
    const store = new FakeUserMemoryStore(['user_1', 'user_2']);
    const embedder = new FakeMemoryEmbedder([
      ['launch money', BASE_VECTOR],
      ['launch budget', vectorAt(0.8, 1)],
      ['org two budget', vectorAt(0.9, 2)],
      ['user two budget', vectorAt(0.95, 3)],
    ]);
    const userMemory = new UserMemoryService(store, embedder);
    const add = (userId: string, organizationId: string, content: string) =>
      userMemory.storeAgentMemories({
        userId,
        organizationId,
        memories: [
          { ...memory, type: 'fact', source: 'conversation', userId, organizationId, content },
        ],
      });
    await add('user_1', 'org_1', 'The launch budget is 40k euros');
    await add('user_1', 'org_2', 'Org two budget is secret');
    await add('user_2', 'org_1', 'User two budget is secret');

    const { controller, agentMemory } = createController();
    Object.assign(agentMemory, {
      search: jest.fn((request: Parameters<UserMemoryService['search']>[0]) =>
        userMemory.search(request),
      ),
    });
    return { controller, agentMemory: agentMemory as typeof agentMemory & { search: jest.Mock } };
  }

  it('finds only the requesting user’s memories of that org (or of none)', async () => {
    const { controller } = await searchController();

    await expect(
      controller.searchMemories(KEY, {
        userId: 'user_1',
        organizationId: 'org_1',
        query: 'How much launch money do we have?',
        limit: 50,
      }),
    ).resolves.toEqual({
      mode: 'semantic',
      results: [
        {
          name: 'the-launch-budget-is-40k-euros',
          description: 'The launch budget is 40k euros',
          type: 'fact',
          match: 'semantic',
          score: expect.closeTo(0.8, 5),
        },
      ],
    });
  });

  it('rejects a missing or wrong internal key before searching', async () => {
    const { controller, agentMemory } = await searchController();
    const body = { userId: 'user_1', organizationId: 'org_1', query: 'budget' };

    await expect(controller.searchMemories(undefined, body)).rejects.toMatchObject({
      status: 401,
    });
    await expect(controller.searchMemories('wrong', body)).rejects.toMatchObject({ status: 401 });
    expect(agentMemory.search).not.toHaveBeenCalled();
  });

  it('logs a failed search without the query vector', async () => {
    const { controller, agentMemory } = await searchController();
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    agentMemory.search.mockRejectedValue(
      Object.assign(new Error('Failed query: select 1\nparams: [0.123456,0.654321]'), {
        cause: Object.assign(new Error('connection terminated'), { code: '57P01' }),
      }),
    );

    await expect(
      controller.searchMemories(KEY, { userId: 'user_1', organizationId: 'org_1', query: 'x' }),
    ).rejects.toMatchObject({ status: 500 });

    const logged = errorLog.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged).toContain('57P01');
    expect(logged).not.toContain('0.123456');
    errorLog.mockRestore();
  });

  it('requires userId, organizationId and a query', async () => {
    const { controller, agentMemory } = await searchController();

    for (const body of [
      { organizationId: 'org_1', query: 'budget' },
      { userId: 'user_1', query: 'budget' },
      { userId: 'user_1', organizationId: 'org_1', query: '  ' },
      { userId: 'user_1', organizationId: 'org_1', query: 'budget', limit: 0 },
    ]) {
      await expect(controller.searchMemories(KEY, body)).rejects.toMatchObject({ status: 400 });
    }
    expect(agentMemory.search).not.toHaveBeenCalled();
  });
});
