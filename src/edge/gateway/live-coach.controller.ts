import {
  BadRequestException,
  Body,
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
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { LiveCoachService } from './live-coach.service';

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const judgeBodySchema = z.object({
  meetingId: z.string().trim().min(1).max(160),
  utterance: z.string().trim().min(1).max(2000),
});

@Controller('api/ai/live-coach')
export class LiveCoachController {
  private readonly logger = new Logger(LiveCoachController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly liveCoachService: LiveCoachService,
  ) {}

  @Post('judge')
  @RequirePermissions(Permission.ORG_VIEW)
  async judge(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    const parsed = judgeBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    if (isBillingV2Enabled()) {
      assertPersonalGate(await this.entitlementService.getUserEntitlement(user.id), 'canUseAI');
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
          this.redis.consumeFixedWindow(`live-coach:user:${hashIdentifier(user.id)}`, 60, 60),
          this.redis.consumeFixedWindow(
            `live-coach:organization:${hashIdentifier(organizationId)}`,
            400,
            60,
          ),
        ]);

        const denied = [userLimit, organizationLimit].filter((limit) => !limit.allowed);
        if (denied.length > 0) {
          const retryAfter = Math.max(...denied.map((limit) => limit.retryAfterSeconds));
          response.setHeader('Retry-After', String(retryAfter));
          throw new HttpException(
            { code: 'LIVE_COACH_RATE_LIMITED', message: 'Too many live coach judgments.' },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      } catch (error) {
        if (error instanceof HttpException) throw error;
        this.logger.error('Live coach limiter failed code=RATE_LIMIT_UNAVAILABLE');
        if (process.env.NODE_ENV === 'production') {
          throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
        }
      }
    }

    response.setHeader('Cache-Control', 'no-store');
    return this.liveCoachService.judge({
      meetingId: parsed.data.meetingId,
      utterance: parsed.data.utterance,
      user,
      organizationId,
    });
  }
}
