import { Body, Controller, HttpCode, HttpException, HttpStatus, Headers, Post } from '@nestjs/common';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { PushProducerService } from './push-producer.service';
import { pushIntentSchema } from './push-producer.types';

/**
 * Internal endpoint other services (meeting-service, task-service, etc) call
 * to fan out a push. Auth is a shared `x-internal-key` header matching the
 * gateway's `INTERNAL_SERVICE_KEY` — same pattern as the existing internal
 * Linear/Jira controllers.
 */
@Controller('api/internal/push')
export class InternalPushController {
  constructor(
    private readonly configService: ConfigService,
    private readonly producer: PushProducerService,
  ) {}

  @Post('deliver')
  @Public()
  @HttpCode(HttpStatus.OK)
  async deliver(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);

    const parsed = pushIntentSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(
        { error: 'ValidationError', details: parsed.error.flatten() },
        HttpStatus.BAD_REQUEST,
      );
    }

    const summary = await this.producer.deliver(parsed.data);
    return { success: true, summary };
  }

  private validateInternalKey(internalKey: string | undefined): void {
    const expected = this.configService.get('INTERNAL_SERVICE_KEY') as string | undefined;
    if (!expected || internalKey !== expected) {
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }
}
