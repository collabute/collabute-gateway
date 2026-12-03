import {
  BadRequestException,
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RedisService } from '@/core/redis/redis.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import {
  FLOW_STT_MAX_CREDITS,
  FLOW_STT_WINDOW_SECONDS,
  flowSttKey,
} from '@/commerce/growth/flow-activation';
import type { RequestUser } from '@/identity/session/types';
import { decodeFlowAudio, FlowTranscribeRequestSchema } from './flow-transcribe';
import { FlowTranscribeService } from './flow-transcribe.service';
import { authorizeVoiceRequest } from './voice-token-issuer';

/**
 * Flow dictation: the finished recording, transcribed once the user stops.
 * Same allowance as the streaming voice token. Obvee does not use this.
 */
@Controller('api/ai/flow-transcribe')
export class FlowTranscribeController {
  private readonly logger = new Logger(FlowTranscribeController.name);

  constructor(
    private readonly entitlementService: EntitlementService,
    private readonly redis: RedisService,
    private readonly flowTranscribe: FlowTranscribeService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async create(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ text: string }> {
    const parsed = FlowTranscribeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_FLOW_AUDIO',
        message: 'Invalid recording.',
      });
    }
    const audio = decodeFlowAudio(parsed.data.audio);
    if (!audio) {
      throw new BadRequestException({
        code: 'INVALID_FLOW_AUDIO',
        message: 'Invalid recording.',
      });
    }

    await authorizeVoiceRequest(
      {
        entitlementService: this.entitlementService,
        redis: this.redis,
        logger: this.logger,
      },
      {
        userId: user.id,
        organizationId: user.activeOrganizationId,
        setHeader: (name, value) => response.setHeader(name, value),
      },
    );

    const text = await this.flowTranscribe.transcribe(audio, parsed.data.language);
    if (this.redis.isAvailable()) {
      void this.redis
        .addCredit(flowSttKey(user.id), FLOW_STT_WINDOW_SECONDS, FLOW_STT_MAX_CREDITS)
        .catch(() => undefined);
    }
    return { text };
  }
}
