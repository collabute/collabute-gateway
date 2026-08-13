import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { LifecycleNudgeService } from './lifecycle-nudge.service';
import type { LifecycleNudgeResult } from './lifecycle-nudge.types';

const personSchema = z
  .object({
    distinct_id: z.string().min(1).optional(),
    properties: z
      .object({
        email: z.string().optional(),
        userEmail: z.string().optional(),
        user_id: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const nudgeBodySchema = z
  .object({
    email: z.string().optional(),
    userId: z.string().min(1).optional(),
    distinctId: z.string().min(1).optional(),
    step: z.string().min(1).max(64).optional(),
    person: personSchema.optional(),
  })
  .passthrough();

@Controller('api/webhooks/posthog/lifecycle-nudge')
export class LifecycleNudgeController {
  constructor(
    private readonly configService: ConfigService,
    private readonly lifecycleNudge: LifecycleNudgeService,
  ) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Headers('x-posthog-lifecycle-secret') secretHeader: string | undefined,
    @Body() body: unknown,
  ): Promise<LifecycleNudgeResult> {
    this.assertSecret(secretHeader);

    const parsed = nudgeBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException('Invalid lifecycle nudge payload', HttpStatus.BAD_REQUEST);
    }

    const person = parsed.data.person;
    return this.lifecycleNudge.handleNudge({
      email:
        parsed.data.email ?? person?.properties?.email ?? person?.properties?.userEmail,
      userId: parsed.data.userId ?? person?.properties?.user_id,
      distinctId: parsed.data.distinctId ?? person?.distinct_id,
      step: parsed.data.step ?? 'day_2',
    });
  }

  private assertSecret(provided: string | undefined): void {
    const expected = this.configService.get('POSTHOG_LIFECYCLE_WEBHOOK_SECRET');
    if (!expected) {
      throw new ServiceUnavailableException('Lifecycle webhook is not configured');
    }
    if (!provided || !secretsMatch(provided, expected)) {
      throw new UnauthorizedException();
    }
  }
}

function secretsMatch(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}
