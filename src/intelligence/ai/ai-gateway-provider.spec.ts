import type { ConfigService } from '@/core/config/config.service';
import {
  AI_GATEWAY_CHAT_MODEL,
  AI_GATEWAY_EMBEDDING_MODEL,
  mergeBedrockGatewayProviderOptions,
} from './ai-gateway-provider';
import { VercelAiService } from './vercel-ai.service';

// Real 'ai' is ESM-only; under --experimental-vm-modules Jest 29 can't load it
// (needs Node 24.9+). The suite only asserts model routing, so stub it.
jest.mock('ai', () => ({
  createGateway: jest.fn(() => ({
    languageModel: jest.fn((modelId: string) => ({ modelId })),
  })),
  generateText: jest.fn(),
  Output: { object: jest.fn() },
}));

describe('AI Gateway provider', () => {
  it('uses Luna as the pinned chat model', () => {
    expect(AI_GATEWAY_CHAT_MODEL).toBe('openai/gpt-5.6-luna');
  });

  it('prefers Bedrock and fails over to OpenAI', () => {
    expect(mergeBedrockGatewayProviderOptions()).toEqual({
      gateway: {
        order: ['bedrock', 'openai'],
        only: ['bedrock', 'openai'],
      },
    });
  });

  it('keeps embeddings on their modality-specific model', () => {
    expect(AI_GATEWAY_EMBEDDING_MODEL).toBe('openai/text-embedding-3-large');
  });

  it('enforces Luna via Bedrock when a caller requests a stale model', async () => {
    const config = {
      get: jest.fn((key: string) =>
        key === 'AI_GATEWAY_API_KEY' ? 'test-ai-gateway-key' : undefined,
      ),
    } as unknown as ConfigService;
    const service = new VercelAiService(config);

    const model = await service.getLanguageModel('anthropic/legacy-model');

    expect(model.modelId).toBe('openai/gpt-5.6-luna');
  });
});
