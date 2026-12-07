import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  type Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import type { RedisService } from '@/core/redis/redis.service';
import type { VoiceTokenService } from './voice-token.service';
import {
  FLOW_STT_MAX_CREDITS,
  FLOW_STT_WINDOW_SECONDS,
  flowSttKey,
} from '@/commerce/growth/flow-activation';

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface VoiceAuthorizeDeps {
  entitlementService: Pick<EntitlementService, 'getEntitlement' | 'getUserEntitlement'>;
  redis: Pick<RedisService, 'isAvailable' | 'consumeFixedWindow'> &
    Partial<Pick<RedisService, 'addCredit'>>;
  logger: Pick<Logger, 'error'>;
}

export interface VoiceTokenIssuerDeps extends VoiceAuthorizeDeps {
  voiceTokenService: Pick<VoiceTokenService, 'mint'>;
}

/**
 * The workspace may use AI, and the user and workspace are inside their
 * voice limits. Shared by the streaming token and Flow's end-of-take
 * transcription, so both spend the same allowance.
 */
export async function authorizeVoiceRequest(
  deps: VoiceAuthorizeDeps,
  input: {
    userId: string;
    organizationId: string | null | undefined;
    setHeader: (name: string, value: string) => void;
  },
): Promise<void> {
  const { userId, organizationId, setHeader } = input;

  if (isBillingV2Enabled()) {
    // Personal plans: dictation belongs to the user, so it works before they
    // join or create a workspace (onboarding asks them to try Flow first).
    // Voice transcription is dictation: unlimited on every plan and not metered.
    assertPersonalGate(await deps.entitlementService.getUserEntitlement(userId), 'canDictate');
  } else {
    if (!organizationId) {
      throw new ForbiddenException({
        code: 'ORGANIZATION_REQUIRED',
        message: 'Organization membership required',
      });
    }
    const entitlement = await deps.entitlementService.getEntitlement(organizationId);
    if (!entitlement.gates.canUseAI) {
      throw new ForbiddenException({
        code: entitlement.gates.reason ?? 'AI_ACCESS_DENIED',
        message: 'AI actions are not available for this workspace.',
      });
    }
  }

  if (!deps.redis.isAvailable()) {
    if (process.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
    }
  } else {
    try {
      const limits = await Promise.all([
        deps.redis.consumeFixedWindow(`voice-token:user:${hashIdentifier(userId)}`, 60, 10 * 60),
        ...(organizationId
          ? [
              deps.redis.consumeFixedWindow(
                `voice-token:organization:${hashIdentifier(organizationId)}`,
                600,
                60 * 60,
              ),
            ]
          : []),
      ]);

      const denied = limits.filter((limit) => !limit.allowed);
      if (denied.length > 0) {
        const retryAfter = Math.max(...denied.map((limit) => limit.retryAfterSeconds));
        setHeader('Retry-After', String(retryAfter));
        throw new HttpException(
          { code: 'VOICE_TOKEN_RATE_LIMITED', message: 'Too many voice token requests.' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      deps.logger.error('Voice token limiter failed code=RATE_LIMIT_UNAVAILABLE');
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      }
    }
  }

}

export async function issueVoiceToken(
  deps: VoiceTokenIssuerDeps,
  input: {
    userId: string;
    organizationId: string | null | undefined;
    setHeader: (name: string, value: string) => void;
  },
) {
  await authorizeVoiceRequest(deps, input);
  input.setHeader('Cache-Control', 'no-store');
  try {
    const token = await deps.voiceTokenService.mint();
    // Each transcription token lets one Flow take count toward the 2,000-word activation.
    if (deps.redis.addCredit && deps.redis.isAvailable()) {
      void deps.redis
        .addCredit(flowSttKey(input.userId), FLOW_STT_WINDOW_SECONDS, FLOW_STT_MAX_CREDITS)
        .catch(() => undefined);
    }
    return token;
  } catch {
    deps.logger.error('Voice token mint failed code=VOICE_TRANSCRIPTION_UNAVAILABLE');
    throw new ServiceUnavailableException({ code: 'VOICE_TRANSCRIPTION_UNAVAILABLE' });
  }
}
