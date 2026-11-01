import {
  Controller,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { VoiceTokenService } from './voice-token.service';

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Controller('api/ai/voice-token')
export class VoiceTokenController {
  private readonly logger = new Logger(VoiceTokenController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly voiceTokenService: VoiceTokenService,
  ) {}

  @Post()
  @RequirePermissions(Permission.ORG_VIEW)
  async create(@CurrentUser() user: RequestUser, @Res({ passthrough: true }) response: Response) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    if (isBillingV2Enabled()) {
      // Voice transcription is dictation: unlimited on every plan and not metered.
      assertPersonalGate(await this.entitlementService.getUserEntitlement(user.id), 'canDictate');
    } else {
      const entitlement = await this.entitlementService.getEntitlement(organizationId);
      if (!entitlement.gates.canUseAI) {
        throw new ForbiddenException({
          code: entitlement.gates.reason ?? 'AI_ACCESS_DENIED',
          message: 'AI actions are not available for this workspace.',
        });
      }
    }

    if (!this.redis.isAvailable()) {
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      }
    } else {
      try {
        const [userLimit, organizationLimit] = await Promise.all([
          this.redis.consumeFixedWindow(`voice-token:user:${hashIdentifier(user.id)}`, 60, 10 * 60),
          this.redis.consumeFixedWindow(
            `voice-token:organization:${hashIdentifier(organizationId)}`,
            600,
            60 * 60,
          ),
        ]);

        const denied = [userLimit, organizationLimit].filter((limit) => !limit.allowed);
        if (denied.length > 0) {
          const retryAfter = Math.max(...denied.map((limit) => limit.retryAfterSeconds));
          response.setHeader('Retry-After', String(retryAfter));
          throw new HttpException(
            { code: 'VOICE_TOKEN_RATE_LIMITED', message: 'Too many voice token requests.' },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      } catch (error) {
        if (error instanceof HttpException) throw error;
        this.logger.error('Voice token limiter failed code=RATE_LIMIT_UNAVAILABLE');
        if (process.env.NODE_ENV === 'production') {
          throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
        }
      }
    }

    response.setHeader('Cache-Control', 'no-store');
    try {
      return await this.voiceTokenService.mint();
    } catch {
      this.logger.error('Voice token mint failed code=VOICE_TRANSCRIPTION_UNAVAILABLE');
      throw new ServiceUnavailableException({ code: 'VOICE_TRANSCRIPTION_UNAVAILABLE' });
    }
  }
}
