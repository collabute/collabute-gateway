import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { Public } from '@/core/common/decorators/public.decorator';
import { WorkosWebhookService } from './workos-webhook.service';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/webhooks/workos')
export class WorkosWebhookController {
  constructor(
    private readonly workosWebhookService: WorkosWebhookService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Req() request: RawBodyRequest,
    @Headers('workos-signature') signatureHeader?: string,
  ): Promise<{ received: true }> {
    const payload = request.rawBody?.toString('utf8');
    if (!payload) {
      trackGatewayEvent(this.analytics, {
        event: GATEWAY_ANALYTICS_EVENTS.WEBHOOK_FAILED,
        distinctId: 'workos_webhook',
        properties: {
          provider: 'workos',
          reason: 'missing_raw_body',
        },
      });
      throw new BadRequestException('Missing raw webhook body');
    }

    try {
      await this.workosWebhookService.handleWebhook(payload, signatureHeader);
    } catch (error) {
      trackGatewayEvent(this.analytics, {
        event: GATEWAY_ANALYTICS_EVENTS.WEBHOOK_FAILED,
        distinctId: 'workos_webhook',
        properties: {
          provider: 'workos',
          error: error instanceof Error ? error.message : String(error),
          hasSignature: Boolean(signatureHeader),
        },
      });
      throw error;
    }

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.WEBHOOK_TRIGGERED,
      distinctId: 'workos_webhook',
      properties: {
        provider: 'workos',
        hasSignature: Boolean(signatureHeader),
      },
    });

    return { received: true };
  }
}
