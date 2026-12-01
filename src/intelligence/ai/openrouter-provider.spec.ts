import type { ConfigService } from '@/core/config/config.service';
import {
  createOpenRouterClient,
  createOpenRouterFetch,
  createOpenRouterProvider,
  OPENROUTER_CHAT_MODEL,
  OPENROUTER_EMBEDDING_MODEL,
} from './openrouter-provider';
import { VercelAiService } from './vercel-ai.service';

jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { object: jest.fn() },
}));

describe('OpenRouter provider', () => {
  it('uses the required provider identity and text model', () => {
    const provider = createOpenRouterProvider('test-openrouter-key');
    const model = provider.chat(OPENROUTER_CHAT_MODEL);

    expect(model.provider).toBe('openrouter.chat');
    expect(model.modelId).toBe('anthropic/claude-haiku-5.5');
  });

  it('keeps embeddings on their modality-specific model', () => {
    const provider = createOpenRouterProvider('test-openrouter-key');
    const model = provider.embeddingModel(OPENROUTER_EMBEDDING_MODEL);

    expect(model.provider).toBe('openrouter.embedding');
    expect(model.modelId).toBe('openai/text-embedding-3-large');
  });

  it('enforces the pinned chat model when a caller requests a stale model', async () => {
    const config = {
      get: jest.fn((key: string) =>
        key === 'OPENROUTER_API_KEY' ? 'test-openrouter-key' : undefined,
      ),
    } as unknown as ConfigService;
    const service = new VercelAiService(config);

    const model = await service.getLanguageModel('anthropic/legacy-model');

    expect(model.modelId).toBe('anthropic/claude-haiku-5.5');
  });

  it('tries the priority tier first and keeps provider fallbacks', async () => {
    const calls: string[] = [];
    const baseFetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? init.body : '');
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const routedFetch = createOpenRouterFetch(baseFetch);

    await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: OPENROUTER_CHAT_MODEL, messages: [] }),
    });
    await routedFetch('https://openrouter.ai/api/v1/embeddings', {
      method: 'POST',
      body: JSON.stringify({ model: OPENROUTER_EMBEDDING_MODEL, input: 'hi' }),
    });

    expect(JSON.parse(calls[0])).toMatchObject({
      service_tier: 'priority',
      provider: { allow_fallbacks: true },
      models: [OPENROUTER_CHAT_MODEL, 'openai/gpt-6-luna'],
    });
    expect(JSON.parse(calls[1]).service_tier).toBeUndefined();
  });

  it('strips sampling parameters Claude Haiku 5.5 rejects', async () => {
    const calls: string[] = [];
    const baseFetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? init.body : '');
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    await createOpenRouterFetch(baseFetch)('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: OPENROUTER_CHAT_MODEL,
        messages: [],
        temperature: 0.2,
        top_p: 0.9,
        top_k: 40,
        max_tokens: 500,
      }),
    });

    const body = JSON.parse(calls[0]);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');
    expect(body).not.toHaveProperty('top_k');
    expect(body.max_tokens).toBe(500);
  });

  it('asks the chat model for high-effort reasoning unless the caller overrides it', async () => {
    const calls: string[] = [];
    const baseFetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(typeof init?.body === 'string' ? init.body : '');
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const routedFetch = createOpenRouterFetch(baseFetch);

    await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: OPENROUTER_CHAT_MODEL, messages: [] }),
    });
    await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: OPENROUTER_CHAT_MODEL,
        messages: [],
        reasoning: { effort: 'low' },
      }),
    });

    expect(JSON.parse(calls[0]).reasoning).toEqual({ effort: 'high' });
    expect(JSON.parse(calls[1]).reasoning).toEqual({ effort: 'low' });
  });

  describe('zero data retention', () => {
    const PRIVACY = { zdr: true, data_collection: 'deny' };

    function recordingFetch() {
      const bodies: Record<string, unknown>[] = [];
      const baseFetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch;
      return { bodies, routedFetch: createOpenRouterFetch(baseFetch) };
    }

    it('restricts chat completions and embeddings to ZDR, no-data-collection endpoints', async () => {
      const { bodies, routedFetch } = recordingFetch();

      await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: OPENROUTER_CHAT_MODEL, messages: [] }),
      });
      await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'openai/gpt-6-luna', messages: [] }),
      });
      await routedFetch('https://openrouter.ai/api/v1/embeddings', {
        method: 'POST',
        body: JSON.stringify({ model: OPENROUTER_EMBEDDING_MODEL, input: ['a', 'b'] }),
      });

      expect(bodies[0].provider).toMatchObject({ ...PRIVACY, allow_fallbacks: true });
      expect(bodies[1].provider).toMatchObject({ ...PRIVACY, allow_fallbacks: true });
      expect(bodies[2].provider).toEqual(PRIVACY);
      expect(bodies[2].input).toEqual(['a', 'b']);
    });

    it('does not let a caller switch ZDR or data collection off', async () => {
      const { bodies, routedFetch } = recordingFetch();
      const unsafe = { zdr: false, data_collection: 'allow', order: ['openai'] };

      await routedFetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: OPENROUTER_CHAT_MODEL, messages: [], provider: unsafe }),
      });
      await routedFetch('https://openrouter.ai/api/v1/embeddings', {
        method: 'POST',
        body: JSON.stringify({ model: OPENROUTER_EMBEDDING_MODEL, input: 'hi', provider: unsafe }),
      });
      await routedFetch('https://openrouter.ai/api/v1/embeddings', {
        method: 'POST',
        body: JSON.stringify({ model: OPENROUTER_EMBEDDING_MODEL, input: 'hi', provider: null }),
      });

      expect(bodies[0].provider).toMatchObject({ ...PRIVACY, order: ['openai'] });
      expect(bodies[1].provider).toEqual({ ...PRIVACY, order: ['openai'] });
      expect(bodies[2].provider).toEqual(PRIVACY);
    });

    it('sends ZDR routing on embeddings made through the OpenAI SDK client', async () => {
      const bodies: Record<string, unknown>[] = [];
      const urls: string[] = [];
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
          urls.push(String(input instanceof Request ? input.url : input));
          bodies.push(JSON.parse(String(init?.body)));
          return new Response(
            JSON.stringify({
              object: 'list',
              model: OPENROUTER_EMBEDDING_MODEL,
              data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
              usage: { prompt_tokens: 1, total_tokens: 1 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        });
      try {
        const client = createOpenRouterClient('test-openrouter-key');
        await client.embeddings.create({
          model: OPENROUTER_EMBEDDING_MODEL,
          input: 'hi',
          encoding_format: 'float',
        });
      } finally {
        fetchSpy.mockRestore();
      }

      expect(urls[0]).toBe('https://openrouter.ai/api/v1/embeddings');
      expect(bodies[0].provider).toEqual(PRIVACY);
    });

    it('sends ZDR routing on embeddings made through the AI SDK provider', async () => {
      const bodies: Record<string, unknown>[] = [];
      const baseFetch = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({
            object: 'list',
            model: OPENROUTER_EMBEDDING_MODEL,
            data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const model = createOpenRouterProvider('test-openrouter-key', baseFetch).embeddingModel(
        OPENROUTER_EMBEDDING_MODEL,
      );
      await model.doEmbed({ values: ['hi'] });

      expect(bodies[0].provider).toEqual(PRIVACY);
    });
  });
});
