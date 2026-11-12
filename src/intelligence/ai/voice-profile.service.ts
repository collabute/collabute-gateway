import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type FlexibleSchema, generateText, NoObjectGeneratedError, Output } from 'ai';
import { createHash } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import type { DictationComplete } from './dictation-clean';
import { type DictationCleanRateLimit, withDictationCleanRouting } from './dictation-clean.service';
import { DICTATION_CLEAN_MODEL } from './model-constants';
import { createOpenRouterProvider } from './openrouter-provider';
import {
  runVoiceProfile,
  VoiceProfileModelSchema,
  type VoiceProfileRequest,
  type VoiceProfileResult,
} from './voice-profile';

/** Per user, per day. The profile is refreshed now and then, not on every dictation. */
export const VOICE_PROFILE_RATE_LIMIT = 10;
const RATE_LIMIT_WINDOW_SECONDS = 86_400;

@Injectable()
export class VoiceProfileService {
  private readonly logger = new Logger(VoiceProfileService.name);
  private openRouter: {
    apiKey: string;
    provider: ReturnType<typeof createOpenRouterProvider>;
  } | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {}

  /** Same model and ZDR routing as dictation clean-up: samples are the user's own words. */
  model(): string {
    return this.configService.get('DICTATION_CLEAN_MODEL')?.trim() || DICTATION_CLEAN_MODEL;
  }

  /** Fixed window per user. Fails open when Redis is down, like dictation clean-up. */
  async consumeRateLimit(userId: string): Promise<DictationCleanRateLimit> {
    if (!this.redis.isAvailable()) return { allowed: true };
    try {
      const result = await this.redis.consumeFixedWindow(
        rateLimitKey(userId),
        VOICE_PROFILE_RATE_LIMIT,
        RATE_LIMIT_WINDOW_SECONDS,
      );
      return result.allowed
        ? { allowed: true }
        : { allowed: false, retryAfterSeconds: result.retryAfterSeconds };
    } catch {
      this.logger.warn('Voice profile rate limiter unavailable; allowing request');
      return { allowed: true };
    }
  }

  /**
   * Gives back the slot a request used when the model failed or timed out, so a flaky upstream
   * doesn't burn the daily allowance. Best effort: Redis errors are ignored.
   */
  async refundRateLimit(userId: string): Promise<void> {
    if (!this.redis.isAvailable()) return;
    try {
      await this.redis.takeCredit(rateLimitKey(userId));
    } catch {
      this.logger.warn('Voice profile rate limit refund failed');
    }
  }

  /** Throws 503 when no model key is configured, so callers check before using a rate-limit slot. */
  assertAvailable(): void {
    if (!this.provider()) throw unavailable();
  }

  async profile(request: VoiceProfileRequest): Promise<VoiceProfileResult> {
    const model = this.model();
    const complete = this.completer(model);
    if (!complete) throw unavailable();

    const started = Date.now();
    const outcome = await runVoiceProfile({ request, complete });

    // Counts and timings only: phrases, corrections and samples must never reach logs.
    this.logger.log(
      `Voice profile model=${model} phrases=${request.topPhrases.length} ` +
        `corrections=${request.topCorrections.length} samples=${request.samples?.length ?? 0} ` +
        `outcome=${outcome.ok ? 'ok' : outcome.reason} ` +
        (outcome.ok
          ? `catchphraseReplaced=${outcome.replaced.catchphrase} correctionReplaced=${outcome.replaced.correction} `
          : '') +
        `ms=${Date.now() - started}`,
    );

    if (outcome.ok) return outcome.profile;
    if (outcome.reason === 'timeout') {
      throw new GatewayTimeoutException({
        code: 'VOICE_PROFILE_TIMEOUT',
        message: 'The voice profile took too long.',
      });
    }
    throw new BadGatewayException({
      code: 'VOICE_PROFILE_FAILED',
      message: 'The voice profile failed.',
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
          output: Output.object<unknown>({
            schema: VoiceProfileModelSchema as unknown as FlexibleSchema<unknown>,
          }),
          temperature: 0,
          maxOutputTokens,
          maxRetries: 0,
          abortSignal: signal,
        });
        return { text: result.text, finishReason: result.finishReason };
      } catch (error) {
        // The answer didn't match the schema: hand back the text so the rules parse it or report it invalid.
        if (NoObjectGeneratedError.isInstance(error)) {
          return { text: error.text ?? '', finishReason: error.finishReason };
        }
        if (!signal.aborted) {
          // Error names and status only. Provider messages can quote the prompt.
          const status = (error as { statusCode?: unknown })?.statusCode;
          this.logger.warn(
            `Voice profile call failed model=${model} error=${errorName(error)}` +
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

/** Hashed so user ids don't appear in Redis keys. */
function rateLimitKey(userId: string): string {
  return `voice-profile:user:${createHash('sha256').update(userId).digest('hex')}`;
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'VOICE_PROFILE_UNAVAILABLE',
    message: 'Voice profiles are not configured.',
  });
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
