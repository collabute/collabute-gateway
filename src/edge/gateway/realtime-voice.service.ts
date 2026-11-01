import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';

const AI_GATEWAY_URL = 'https://ai-gateway.vercel.sh';
const REALTIME_SOCKET_URL = 'wss://ai-gateway.vercel.sh/v4/ai/realtime-model';

/**
 * Realtime speech-to-speech models Obvee may use. Every entry must run with
 * Zero Data Retention on AI Gateway. Gemini Live (no ZDR provider) and
 * GPT-Live (retains data) are deliberately absent.
 */
export const REALTIME_VOICE_ALLOWED_MODELS: readonly string[] = ['spacexai/grok-voice-3.0'];
export const REALTIME_VOICE_DEFAULT_MODEL = 'spacexai/grok-voice-3.0';

/** How long the client secret stays valid for opening the WebSocket. */
export const REALTIME_VOICE_TOKEN_TTL_SECONDS = 120;

export class RealtimeVoiceModelNotAllowedError extends Error {
  constructor(readonly model: string) {
    super(
      `REALTIME_VOICE_MODEL "${model}" is not an allowed zero-data-retention realtime model ` +
        `(allowed: ${REALTIME_VOICE_ALLOWED_MODELS.join(', ')})`,
    );
    this.name = 'RealtimeVoiceModelNotAllowedError';
  }
}

export interface RealtimeVoiceSettings {
  model: string;
  /** Empty string means the model's own default voice. */
  voice: string;
}

/** The desktop's FlowLiveToken ({ token, url, model }) plus session details. */
export interface RealtimeVoiceToken extends RealtimeVoiceSettings {
  token: string;
  url: string;
  /** ISO 8601 time after which the token can no longer open a socket. */
  expiresAt: string;
  /** Id the client reports usage against (`POST /api/ai/realtime-voice-usage`). */
  sessionId: string;
}

/** Resolves model and voice from config; throws when the model is not allow-listed. */
export function resolveRealtimeVoiceSettings(
  model: string | undefined,
  voice: string | undefined,
): RealtimeVoiceSettings {
  const resolvedModel = model?.trim() || REALTIME_VOICE_DEFAULT_MODEL;
  if (!REALTIME_VOICE_ALLOWED_MODELS.includes(resolvedModel)) {
    throw new RealtimeVoiceModelNotAllowedError(resolvedModel);
  }
  return { model: resolvedModel, voice: voice?.trim() ?? '' };
}

/** Upstream expiresAt may be epoch seconds or milliseconds; normalise to ISO. */
function expiresAtIso(value: unknown, now: number): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  return new Date(now + REALTIME_VOICE_TOKEN_TTL_SECONDS * 1000).toISOString();
}

/**
 * Mints short-lived AI Gateway client secrets for Obvee's realtime voice
 * (speech-to-speech) so the desktop never holds the AI Gateway key.
 */
@Injectable()
export class RealtimeVoiceService implements OnModuleInit {
  private readonly logger = new Logger(RealtimeVoiceService.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    try {
      this.settings();
    } catch (error) {
      // Refuse per request rather than taking the whole gateway down.
      this.logger.error(`${String(error)}; realtime voice tokens will be refused`);
    }
  }

  settings(): RealtimeVoiceSettings {
    return resolveRealtimeVoiceSettings(
      this.configService.get('REALTIME_VOICE_MODEL'),
      this.configService.get('REALTIME_VOICE_NAME'),
    );
  }

  async mint(): Promise<RealtimeVoiceToken> {
    const { model, voice } = this.settings();
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) throw new Error('AI Gateway is not configured');

    const response = await fetch(`${AI_GATEWAY_URL}/v1/realtime/client-secrets`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'ai-gateway-protocol-version': '0.0.1',
        'ai-gateway-auth-method': 'api-key',
      },
      body: JSON.stringify({ model, expiresIn: REALTIME_VOICE_TOKEN_TTL_SECONDS }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) throw new Error(`AI Gateway token request failed with ${response.status}`);
    const value = (await response.json()) as { token?: unknown; expiresAt?: unknown };
    if (typeof value.token !== 'string' || value.token.length === 0) {
      throw new Error('AI Gateway returned an invalid token');
    }

    const url = new URL(REALTIME_SOCKET_URL);
    url.searchParams.set('ai-model-id', model);

    return {
      token: value.token,
      url: url.toString(),
      model,
      voice,
      expiresAt: expiresAtIso(value.expiresAt, Date.now()),
      sessionId: randomUUID(),
    };
  }
}
