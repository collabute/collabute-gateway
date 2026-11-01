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
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled, type UserEntitlement } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { RealtimeVoiceModelNotAllowedError, RealtimeVoiceService } from './realtime-voice.service';

/** Longest stretch one usage report may bill (the client reports every 30 s). */
export const REALTIME_VOICE_MAX_REPORT_SECONDS = 60;

const UsageReportSchema = z.object({
  sessionId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,128}$/, 'sessionId must be 1-128 letters, digits, - or _'),
  /** Report number within the session; retries reuse it so billing stays exactly-once. */
  seq: z.number().int().min(0).max(100_000),
  seconds: z.number().finite(),
});

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function clampReportSeconds(seconds: number): number {
  return Math.min(REALTIME_VOICE_MAX_REPORT_SECONDS, Math.max(0, Math.ceil(seconds)));
}

function obveeSecondsLeft(entitlement: UserEntitlement) {
  const includedLeftSeconds = Math.max(
    0,
    entitlement.obvee.includedSeconds - entitlement.obvee.usedSeconds,
  );
  const creditSeconds = Math.max(0, entitlement.obvee.creditSeconds);
  return {
    includedLeftSeconds,
    creditSeconds,
    remainingSeconds: includedLeftSeconds + creditSeconds,
  };
}

/**
 * Obvee realtime voice (speech-to-speech through AI Gateway). The desktop
 * gets a short-lived client secret per session and reports talk time while
 * the session runs; the AI Gateway key never leaves the server.
 */
@Controller('api/ai')
export class RealtimeVoiceController {
  private readonly logger = new Logger(RealtimeVoiceController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly realtimeVoiceService: RealtimeVoiceService,
  ) {}

  @Post('realtime-voice-token')
  @RequirePermissions(Permission.ORG_VIEW)
  async createToken(
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    if (isBillingV2Enabled()) {
      // Realtime voice is Obvee: Pro or higher (or credits), metered in seconds.
      assertPersonalGate(await this.entitlementService.getUserEntitlement(user.id), 'canUseObvee');
    } else {
      const entitlement = await this.entitlementService.getEntitlement(organizationId);
      if (!entitlement.gates.canUseAI) {
        throw new ForbiddenException({
          code: entitlement.gates.reason ?? 'AI_ACCESS_DENIED',
          message: 'AI actions are not available for this workspace.',
        });
      }
    }

    try {
      this.realtimeVoiceService.settings();
    } catch (error) {
      if (!(error instanceof RealtimeVoiceModelNotAllowedError)) throw error;
      this.logger.error(
        `Realtime voice refused code=REALTIME_VOICE_MODEL_NOT_ALLOWED ${error.message}`,
      );
      throw new ServiceUnavailableException({
        code: 'REALTIME_VOICE_MODEL_NOT_ALLOWED',
        message: 'Realtime voice is misconfigured: the configured model is not allowed.',
      });
    }

    await this.enforceRateLimit(
      [
        { key: `realtime-voice-token:user:${hashIdentifier(user.id)}`, limit: 30, window: 10 * 60 },
        {
          key: `realtime-voice-token:organization:${hashIdentifier(organizationId)}`,
          limit: 300,
          window: 60 * 60,
        },
      ],
      response,
      { code: 'REALTIME_VOICE_TOKEN_RATE_LIMITED', message: 'Too many realtime voice requests.' },
      { failClosedInProduction: true },
    );

    response.setHeader('Cache-Control', 'no-store');
    try {
      return await this.realtimeVoiceService.mint();
    } catch (error) {
      this.logger.error(
        `Realtime voice token mint failed code=REALTIME_VOICE_UNAVAILABLE ${String(error)}`,
      );
      throw new ServiceUnavailableException({ code: 'REALTIME_VOICE_UNAVAILABLE' });
    }
  }

  /**
   * Talk time for a live session, reported every 30 s and at session end.
   * Each (sessionId, seq) bills once; each report bills 0..60 s. Returns the
   * Obvee seconds left so the client can end the session at 0.
   */
  @Post('realtime-voice-usage')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.ORG_VIEW)
  async reportUsage(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const parsed = UsageReportSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_REALTIME_VOICE_USAGE',
        message: 'sessionId (string), seq (integer >= 0) and seconds (number) are required.',
      });
    }
    const { sessionId, seq } = parsed.data;
    const seconds = clampReportSeconds(parsed.data.seconds);
    response.setHeader('Cache-Control', 'no-store');

    if (!isBillingV2Enabled()) {
      // Organization billing does not meter Obvee seconds.
      return { metered: false, recorded: false, seconds, remainingSeconds: null };
    }

    // Never block metering on a limiter outage; only cap abusive volumes.
    await this.enforceRateLimit(
      [
        {
          key: `realtime-voice-usage:user:${hashIdentifier(user.id)}`,
          limit: 240,
          window: 10 * 60,
        },
      ],
      response,
      { code: 'REALTIME_VOICE_USAGE_RATE_LIMITED', message: 'Too many usage reports.' },
      { failClosedInProduction: false },
    );

    let recorded = false;
    if (seconds > 0) {
      try {
        const result = await this.entitlementService.recordObveeUsage(
          user.id,
          `realtime:${sessionId}:${seq}`,
          seconds,
          'voice_turn',
        );
        recorded = result.recorded;
      } catch (error) {
        this.logger.error(
          `Realtime voice usage failed code=REALTIME_VOICE_USAGE_UNAVAILABLE user=${user.id} ${String(error)}`,
        );
        // The client retries with the same seq; the event key keeps it exactly-once.
        throw new ServiceUnavailableException({ code: 'REALTIME_VOICE_USAGE_UNAVAILABLE' });
      }
    }

    const entitlement = await this.entitlementService.getUserEntitlement(user.id);
    return {
      metered: true,
      recorded,
      seconds,
      ...obveeSecondsLeft(entitlement),
    };
  }

  private async enforceRateLimit(
    limits: Array<{ key: string; limit: number; window: number }>,
    response: Response,
    denial: { code: string; message: string },
    options: { failClosedInProduction: boolean },
  ): Promise<void> {
    const failClosed = options.failClosedInProduction && process.env.NODE_ENV === 'production';
    if (!this.redis.isAvailable()) {
      if (failClosed) throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      return;
    }
    try {
      const results = await Promise.all(
        limits.map(({ key, limit, window }) => this.redis.consumeFixedWindow(key, limit, window)),
      );
      const denied = results.filter((result) => !result.allowed);
      if (denied.length > 0) {
        const retryAfter = Math.max(...denied.map((result) => result.retryAfterSeconds));
        response.setHeader('Retry-After', String(retryAfter));
        throw new HttpException(denial, HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(`Realtime voice limiter failed code=RATE_LIMIT_UNAVAILABLE`);
      if (failClosed) throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
    }
  }
}
