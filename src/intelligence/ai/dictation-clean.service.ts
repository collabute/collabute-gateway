import { Injectable, Logger } from '@nestjs/common';
import { createGateway, type GatewayProviderOptions } from '@ai-sdk/gateway';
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

/** Per user, per minute. Several sentences a second while talking stays well under this. */
export const DICTATION_CLEAN_RATE_LIMIT = 240;
const RATE_LIMIT_WINDOW_SECONDS = 60;

/** Every request is restricted to providers with a Zero Data Retention agreement. */
export const DICTATION_CLEAN_GATEWAY_OPTIONS = {
  zeroDataRetention: true,
  disallowPromptTraining: true,
  sort: 'ttft',
  tags: ['flow-dictation-clean'],
} satisfies GatewayProviderOptions;

export type DictationCleanRateLimit = { allowed: true } | { allowed: false; retryAfterSeconds: number };

@Injectable()
export class DictationCleanService {
  private readonly logger = new Logger(DictationCleanService.name);
  private gateway: { apiKey: string; provider: ReturnType<typeof createGateway> } | null = null;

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
    this.logger.debug(
      `Dictation clean model=${model} segments=${request.segments.length} cleaned=${stats.cleaned} ` +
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
          model: provider.languageModel(model),
          instructions,
          prompt,
          temperature: 0,
          maxOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
          providerOptions: { gateway: DICTATION_CLEAN_GATEWAY_OPTIONS },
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

  private provider(): ReturnType<typeof createGateway> | null {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) return null;
    if (this.gateway?.apiKey !== apiKey) {
      this.gateway = { apiKey, provider: createGateway({ apiKey }) };
    }
    return this.gateway.provider;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
