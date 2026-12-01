import { Injectable, Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { createHash } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import {
  cleanDictation,
  type DictationCleanRequest,
  type DictationCleanResult,
  type DictationComplete,
} from './dictation-clean';
import { DICTATION_CLEAN_MODEL } from './model-constants';
import { createOpenRouterProvider } from './openrouter-provider';

/** Per user, per minute. Several sentences a second while talking stays well under this. */
export const DICTATION_CLEAN_RATE_LIMIT = 240;
const RATE_LIMIT_WINDOW_SECONDS = 60;

/**
 * OpenRouter routing for every clean-up request: fastest provider first. Zero
 * Data Retention and no data collection are forced by the shared OpenRouter
 * fetch (OPENROUTER_PRIVACY_ROUTING) on every request.
 */
export const DICTATION_CLEAN_PROVIDER_ROUTING = {
  sort: 'latency',
} as const;

/** The user is waiting on the paste: no thinking step. */
export const DICTATION_CLEAN_REASONING = { effort: 'none' } as const;

/**
 * Adds the dictation routing to OpenRouter chat requests. Pass it as the base
 * fetch of createOpenRouterProvider, whose shared fetch forces ZDR routing.
 */
export function withDictationCleanRouting(baseFetch: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const body = init?.body;
    if (typeof body !== 'string') return baseFetch(input, init);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return baseFetch(input, init);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return baseFetch(input, init);
    }
    const request = parsed as Record<string, unknown>;
    const provider =
      typeof request.provider === 'object' && request.provider !== null ? request.provider : {};
    return baseFetch(input, {
      ...init,
      body: JSON.stringify({
        ...request,
        provider: { ...provider, ...DICTATION_CLEAN_PROVIDER_ROUTING },
        reasoning: DICTATION_CLEAN_REASONING,
      }),
    });
  };
}

export type DictationCleanRateLimit = { allowed: true } | { allowed: false; retryAfterSeconds: number };

@Injectable()
export class DictationCleanService {
  private readonly logger = new Logger(DictationCleanService.name);
  private openRouter: { apiKey: string; provider: ReturnType<typeof createOpenRouterProvider> } | null =
    null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {}

  model(): string {
    return this.configService.get('DICTATION_CLEAN_MODEL')?.trim() || DICTATION_CLEAN_MODEL;
  }

  /** Fixed window per user. Fails open: dictation must keep working when Redis is down. */
  async consumeRateLimit(userId: string): Promise<DictationCleanRateLimit> {
    if (!this.redis.isAvailable()) return { allowed: true };
    try {
      const result = await this.redis.consumeFixedWindow(
        `dictation-clean:user:${createHash('sha256').update(userId).digest('hex')}`,
        DICTATION_CLEAN_RATE_LIMIT,
        RATE_LIMIT_WINDOW_SECONDS,
      );
      return result.allowed
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: result.retryAfterSeconds };
    } catch {
      this.logger.warn('Dictation clean rate limiter unavailable; allowing request');
      return { allowed: true };
    }
  }

  async clean(request: DictationCleanRequest): Promise<DictationCleanResult> {
    const model = this.model();
    const started = Date.now();
    const outcome = await cleanDictation({ request, model, complete: this.completer(model) });

    // Counts and timings only: transcript text must never reach logs.
    const { stats } = outcome;
    this.logger.log(
      `Dictation clean model=${model} segments=${request.segments.length} ` +
        `vocabulary=${request.context?.vocabulary?.length ?? 0} cleaned=${stats.cleaned} ` +
        `unchanged=${stats.unchanged} rejected=${stats.rejected} failed=${stats.failed} ` +
        `timedOut=${stats.timedOut} ms=${Date.now() - started}`,
    );

    return { segments: outcome.segments, model: outcome.model };
  }

  private completer(model: string): DictationComplete | null {
    const provider = this.provider();
    if (!provider) return null;

    return async ({ instructions, prompt, maxOutputTokens, signal }) => {
      try {
        const result = await generateText({
          model: provider.chat(model),
          instructions,
          prompt,
          temperature: 0,
          maxOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
        });
        return { text: result.text, finishReason: result.finishReason };
      } catch (error) {
        if (!signal.aborted) {
          // Error names and status only. Provider messages can quote the prompt.
          const status = (error as { statusCode?: unknown })?.statusCode;
          this.logger.warn(
            `Dictation clean call failed model=${model} error=${errorName(error)}` +
              (typeof status === 'number' ? ` status=${status}` : ''),
          );
        }
        throw error;
      }
    };
  }

  private provider(): ReturnType<typeof createOpenRouterProvider> | null {
    const apiKey = this.configService.get('OPENROUTER_API_KEY');
    if (!apiKey) return null;
    if (this.openRouter?.apiKey !== apiKey) {
      this.openRouter = {
        apiKey,
        provider: createOpenRouterProvider(apiKey, withDictationCleanRouting()),
      };
    }
    return this.openRouter.provider;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
