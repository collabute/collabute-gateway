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
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { RequestUser } from '@/identity/session/types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { TTS_MAX_CHARS, TTS_SAMPLE_RATE, TtsService } from './tts.service';

const TtsRequestSchema = z.object({
  text: z.string().trim().min(1).max(TTS_MAX_CHARS),
});

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Spoken replies for the voice agent. Streams raw PCM
 * (16-bit little-endian, mono, 24 kHz) as ElevenLabs produces it.
 */
@Controller('api/ai/tts')
export class TtsController {
  private readonly logger = new Logger(TtsController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly ttsService: TtsService,
  ) {}

  @Post()
  @RequirePermissions(Permission.ORG_VIEW)
  async speak(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const parsed = TtsRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(`text is required (at most ${TTS_MAX_CHARS} characters)`);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new ForbiddenException('Organization membership required');

    const entitlement = await this.entitlementService.getEntitlement(organizationId);
    if (!entitlement.gates.canUseAI) {
      throw new ForbiddenException({
        code: entitlement.gates.reason ?? 'AI_ACCESS_DENIED',
        message: 'AI actions are not available for this workspace.',
      });
    }

    await this.enforceRateLimit(user.id, organizationId, response);

    const abort = new AbortController();
    response.once('close', () => abort.abort());

    let audio: ReadableStream<Uint8Array>;
    try {
      audio = await this.ttsService.stream(parsed.data.text, abort.signal);
    } catch (error) {
      this.logger.error(`TTS failed code=TTS_UNAVAILABLE ${String(error)}`);
      throw new ServiceUnavailableException({ code: 'TTS_UNAVAILABLE' });
    }

    response.status(200);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('X-Audio-Format', `pcm_s16le;rate=${TTS_SAMPLE_RATE};channels=1`);
    response.setHeader('Cache-Control', 'no-store');
    response.socket?.setNoDelay(true);

    Readable.fromWeb(audio as unknown as NodeWebReadableStream<Uint8Array>)
      .on('error', (error) => {
        this.logger.warn(`TTS stream ended early: ${String(error)}`);
        if (!response.writableEnded) response.end();
      })
      .pipe(response);
  }

  private async enforceRateLimit(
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
        this.redis.consumeFixedWindow(`tts:user:${hashIdentifier(userId)}`, 60, 10 * 60),
        this.redis.consumeFixedWindow(
          `tts:organization:${hashIdentifier(organizationId)}`,
          600,
          60 * 60,
        ),
      ]);
      const denied = [userLimit, organizationLimit].filter((limit) => !limit.allowed);
      if (denied.length > 0) {
        const retryAfter = Math.max(...denied.map((limit) => limit.retryAfterSeconds));
        response.setHeader('Retry-After', String(retryAfter));
        throw new HttpException(
          { code: 'TTS_RATE_LIMITED', message: 'Too many speech requests.' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('TTS limiter failed code=RATE_LIMIT_UNAVAILABLE');
      if (process.env.NODE_ENV === 'production') {
        throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
      }
    }
  }
}
