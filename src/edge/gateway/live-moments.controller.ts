import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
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
import { liveMomentsBodySchema } from './live-moments.logic';
import { LiveMomentsService } from './live-moments.service';

export const LIVE_MOMENTS_USER_LIMIT = 20;
export const LIVE_MOMENTS_ORGANIZATION_LIMIT = 600;
const LIVE_MOMENTS_WINDOW_SECONDS = 60;

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Controller('api/ai/live-moments')
export class LiveMomentsController {
  private readonly logger = new Logger(LiveMomentsController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly liveMomentsService: LiveMomentsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.ORG_VIEW)
  async detect(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    const parsed = liveMomentsBodySchema.safeParse(body);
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

    await this.consumeRateLimit(user.id, organizationId, response);

    response.setHeader('Cache-Control', 'no-store');
    return this.liveMomentsService.detect({
      meetingId: parsed.data.meetingId,
      mode: parsed.data.mode,
      lines: parsed.data.lines,
      newFrom: parsed.data.newFrom,
      alreadyShown: parsed.data.alreadyShown,
      user,
      organizationId,
    });
  }

  private async consumeRateLimit(
    userId: string,
    organizationId: string,
    response: Response,
  ): Promise<void> {
    if (!this.redis.isAvailable()) {
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      }
      return;
    }

    try {
      const [userLimit, organizationLimit] = await Promise.all([
        this.redis.consumeFixedWindow(
          `live-moments:user:${hashIdentifier(userId)}`,
          LIVE_MOMENTS_USER_LIMIT,
          LIVE_MOMENTS_WINDOW_SECONDS,
        ),
        this.redis.consumeFixedWindow(
          `live-moments:organization:${hashIdentifier(organizationId)}`,
          LIVE_MOMENTS_ORGANIZATION_LIMIT,
          LIVE_MOMENTS_WINDOW_SECONDS,
        ),
      ]);

      const denied = [userLimit, organizationLimit].filter((limit) => !limit.allowed);
      if (denied.length > 0) {
        const retryAfter = Math.max(...denied.map((limit) => limit.retryAfterSeconds));
        response.setHeader('Retry-After', String(retryAfter));
        throw new HttpException(
          { code: 'LIVE_MOMENTS_RATE_LIMITED', message: 'Too many live moment requests.' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Live moments limiter failed code=RATE_LIMIT_UNAVAILABLE');
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      }
    }
  }
}
