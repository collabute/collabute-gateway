import {
  BadRequestException,
  Body,
  Controller,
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
import { DictationCleanRequestSchema, type DictationCleanResult } from './dictation-clean';
import { DictationCleanService } from './dictation-clean.service';

/**
 * Flow dictation clean-up. Signed-in only (global auth guard). Flow is free and
 * unlimited on every plan, so there is deliberately no billing gate or metering
 * here; only a per-user rate limit against runaway clients.
 */
@Controller('api/ai/dictation-clean')
export class DictationCleanController {
  constructor(private readonly dictationClean: DictationCleanService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async clean(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DictationCleanResult> {
    const parsed = DictationCleanRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DICTATION_CLEAN_REQUEST',
        // Paths and messages only; zod issues never carry the input values here.
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    const limit = await this.dictationClean.consumeRateLimit(user.id);
    if (!limit.allowed) {
      response.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        { code: 'DICTATION_CLEAN_RATE_LIMITED', message: 'Too many dictation clean-up requests.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.dictationClean.clean(parsed.data);
  }
}
