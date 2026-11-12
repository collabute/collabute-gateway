import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { generateText } from 'ai';
import { createHash } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import type { DictationComplete } from './dictation-clean';
import { type DictationCleanRateLimit, withDictationCleanRouting } from './dictation-clean.service';
import {
  runTransform,
  transformKind,
  type DictationTransformRequest,
  type DictationTransformResult,
} from './dictation-transform';
import { DICTATION_CLEAN_MODEL } from './model-constants';
import { createOpenRouterProvider } from './openrouter-provider';

/** Per user, per hour. Transforms are deliberate shortcut presses, not a stream. */
export const DICTATION_TRANSFORM_RATE_LIMIT = 60;
const RATE_LIMIT_WINDOW_SECONDS = 3_600;

@Injectable()
export class DictationTransformService {
  private readonly logger = new Logger(DictationTransformService.name);
  private openRouter: { apiKey: string; provider: ReturnType<typeof createOpenRouterProvider> } | null =
    null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {}

  /** Same model and ZDR routing as dictation clean-up. */
  model(): string {
    return this.configService.get('DICTATION_CLEAN_MODEL')?.trim() || DICTATION_CLEAN_MODEL;
  }

  /** Fixed window per user. Fails open when Redis is down, like dictation clean-up. */
  async consumeRateLimit(userId: string): Promise<DictationCleanRateLimit> {
    if (!this.redis.isAvailable()) return { allowed: true };
    try {
      const result = await this.redis.consumeFixedWindow(
        `dictation-transform:user:${createHash('sha256').update(userId).digest('hex')}`,
        DICTATION_TRANSFORM_RATE_LIMIT,
        RATE_LIMIT_WINDOW_SECONDS,
      );
      return result.allowed
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: result.retryAfterSeconds };
    } catch {
      this.logger.warn('Dictation transform rate limiter unavailable; allowing request');
      return { allowed: true };
    }
  }

  /** Throws 503 when no model key is configured, so callers check before using a rate-limit slot. */
  assertAvailable(): void {
    if (!this.provider()) throw unavailable();
  }

  async transform(request: DictationTransformRequest): Promise<DictationTransformResult> {
    const model = this.model();
    const complete = this.completer(model);
    if (!complete) throw unavailable();

    const started = Date.now();
    const outcome = await runTransform({ request, complete });

    // Kind, counts and timings only: selected text and custom instructions must never reach logs.
    this.logger.log(
      `Dictation transform model=${model} transform=${transformKind(request.transform)} ` +
        `chars=${request.text.length} outcome=${outcome.ok ? 'ok' : outcome.reason} ` +
        `outChars=${outcome.ok ? outcome.text.length : 0} ms=${Date.now() - started}`,
    );

    if (outcome.ok) return { text: outcome.text };
    if (outcome.reason === 'timeout') {
      throw new GatewayTimeoutException({
        code: 'DICTATION_TRANSFORM_TIMEOUT',
        message: 'The transform took too long.',
      });
    }
    throw new BadGatewayException({
      code: 'DICTATION_TRANSFORM_FAILED',
      message: 'The transform failed.',
      reason: outcome.reason,
    });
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
            `Dictation transform call failed model=${model} error=${errorName(error)}` +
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

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'DICTATION_TRANSFORM_UNAVAILABLE',
    message: 'Transforms are not configured.',
  });
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
