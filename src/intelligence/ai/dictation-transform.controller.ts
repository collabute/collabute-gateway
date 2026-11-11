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
import { DictationTransformRequestSchema, type DictationTransformResult } from './dictation-transform';
import { DictationTransformService } from './dictation-transform.service';

/**
 * Flow transforms (rewrite selected text). Signed-in only (global auth guard).
 * Part of Flow, which is free and unlimited on every plan, so like dictation
 * clean-up there is no billing gate or metering; only a per-user rate limit.
 */
@Controller('api/ai/dictation-transform')
export class DictationTransformController {
  constructor(private readonly dictationTransform: DictationTransformService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async transform(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DictationTransformResult> {
    const parsed = DictationTransformRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_DICTATION_TRANSFORM_REQUEST',
        message: 'Invalid transform request.',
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

    this.dictationTransform.assertAvailable();
    const limit = await this.dictationTransform.consumeRateLimit(user.id);
    if (!limit.allowed) {
      response.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        { code: 'DICTATION_TRANSFORM_RATE_LIMITED', message: 'Too many transform requests.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return this.dictationTransform.transform(parsed.data);
  }
}
