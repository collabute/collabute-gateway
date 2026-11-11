import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  GatewayTimeoutException,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { VoiceProfileRequestSchema, type VoiceProfileResult } from './voice-profile';
import { VoiceProfileService } from './voice-profile.service';

/**
 * Flow "Your Voice" profile from dictation aggregates. Signed-in only (global
 * auth guard). Part of Flow, so no billing gate; only a per-user daily limit.
 */
@Controller('api/ai/voice-profile')
export class VoiceProfileController {
  constructor(private readonly voiceProfile: VoiceProfileService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async profile(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<VoiceProfileResult> {
    const parsed = VoiceProfileRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_VOICE_PROFILE_REQUEST',
        message: 'Invalid voice profile request.',
        // Paths and messages only; zod issues never carry the input values here. `details` is what
        // GatewayExceptionFilter forwards to the client.
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      });
    }

    this.voiceProfile.assertAvailable();
    const limit = await this.voiceProfile.consumeRateLimit(user.id);
    if (!limit.allowed) {
      response.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        { code: 'VOICE_PROFILE_RATE_LIMITED', message: 'Too many voice profile requests.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      return await this.voiceProfile.profile(parsed.data);
    } catch (error) {
      // A failed or timed-out answer doesn't count against the daily limit.
      if (error instanceof BadGatewayException || error instanceof GatewayTimeoutException) {
        await this.voiceProfile.refundRateLimit(user.id);
      }
      throw error;
    }
  }
}
