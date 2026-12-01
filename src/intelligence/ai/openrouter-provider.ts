import { createOpenAI } from '@ai-sdk/openai';
import OpenAI from 'openai';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_CHAT_MODEL = 'anthropic/claude-haiku-5.5';
export const OPENROUTER_EMBEDDING_MODEL = 'openai/text-embedding-3-large';

/**
 * Priority tier is tried first and sorted by throughput, then other providers
 * are used if it fails. That is OpenRouter's fast, higher-reliability pool.
 */
export const OPENROUTER_SERVICE_TIER = 'priority';

/** Tried in order when the chat model is rate-limited or unavailable upstream. */
export const OPENROUTER_CHAT_FALLBACK_MODELS = ['openai/gpt-6-luna'] as const;

/**
 * Claude Haiku 5.5 rejects non-default sampling parameters with a 400, so they
 * are stripped from chat model requests. Steer output from the prompt instead.
 */
const CHAT_MODEL_UNSUPPORTED_PARAMS = ['temperature', 'top_p', 'top_k'] as const;

/** Let the chat model think as much as it needs. Callers can still override per request. */
export const OPENROUTER_CHAT_REASONING = { effort: 'high' } as const;

const openRouterHeaders = {
  'HTTP-Referer': 'https://collabute.ai',
  'X-Title': 'Collabute',
} as const;

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Forced onto the `provider` routing of every OpenRouter request body (chat
 * completions, embeddings and any other endpoint): only Zero Data Retention
 * endpoints, and only providers that don't collect or train on the data. It
 * is applied last, so callers can't switch it off.
 */
export const OPENROUTER_PRIVACY_ROUTING = { zdr: true, data_collection: 'deny' } as const;

/** Chat-only defaults: model pinning, fallbacks, reasoning and the priority tier. */
function withChatRouting(parsed: Record<string, unknown>): Record<string, unknown> {
  const provider = isJsonObject(parsed.provider) ? parsed.provider : {};
  const isChatModel = parsed.model === OPENROUTER_CHAT_MODEL;
  const request = { ...parsed };
  if (isChatModel) {
    for (const param of CHAT_MODEL_UNSUPPORTED_PARAMS) delete request[param];
    request.reasoning = {
      ...OPENROUTER_CHAT_REASONING,
      ...(isJsonObject(parsed.reasoning) ? parsed.reasoning : {}),
    };
  }
  return {
    ...request,
    ...(isChatModel && parsed.models === undefined
      ? { models: [OPENROUTER_CHAT_MODEL, ...OPENROUTER_CHAT_FALLBACK_MODELS] }
      : {}),
    service_tier: parsed.service_tier ?? OPENROUTER_SERVICE_TIER,
    provider: {
      ...provider,
      allow_fallbacks: provider.allow_fallbacks ?? true,
    },
  };
}

export function createOpenRouterFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const body = init?.body;
    if (typeof body !== 'string') {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return baseFetch(input, init);
    }
    if (!isJsonObject(parsed)) {
      return baseFetch(input, init);
    }

    const request = requestUrl(input).includes('/chat/completions')
      ? withChatRouting(parsed)
      : parsed;
    const provider = isJsonObject(request.provider) ? request.provider : {};
    return baseFetch(input, {
      ...init,
      body: JSON.stringify({
        ...request,
        provider: { ...provider, ...OPENROUTER_PRIVACY_ROUTING },
      }),
    });
  };
}

export function createOpenRouterProvider(
  apiKey: string,
  baseFetch?: typeof fetch,
): ReturnType<typeof createOpenAI> {
  return createOpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    name: 'openrouter',
    headers: openRouterHeaders,
    fetch: createOpenRouterFetch(baseFetch),
  });
}

export function createOpenRouterClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: openRouterHeaders,
    fetch: createOpenRouterFetch(),
  });
}
