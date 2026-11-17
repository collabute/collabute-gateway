import {
  BadRequestException,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { ConfigService } from '@/core/config/config.service';
import { EmailAnalyticsService } from './email-analytics.service';
import { parseSesEvent } from './ses-event';
import { isSnsUrl, parseSnsEnvelope, SnsMessageVerifier } from './sns-message';

export const SNS_MESSAGE_VERIFIER = Symbol('SNS_MESSAGE_VERIFIER');

export type SesWebhookResult =
  | { status: 'confirmed' | 'unsubscribed' | 'stored' | 'duplicate' | 'ignored' };

/**
 * Receives SES events through an SNS HTTPS subscription. Only messages signed
 * by SNS for the configured topic (SES_EVENTS_TOPIC_ARN) are accepted.
 */
@Controller('api/webhooks/ses')
export class SesWebhookController {
  private readonly logger = new Logger(SesWebhookController.name);
  private readonly topicArn: string | undefined;

  constructor(
    configService: ConfigService,
    private readonly analytics: EmailAnalyticsService,
    @Inject(SNS_MESSAGE_VERIFIER) private readonly verifier: SnsMessageVerifier,
  ) {
    this.topicArn = configService.get('SES_EVENTS_TOPIC_ARN')?.trim() || undefined;
  }

  @Post()
  @Public()
  @SkipThrottle()
  @HttpCode(HttpStatus.OK)
  async receive(@Req() request: Request): Promise<SesWebhookResult> {
    const envelope = parseSnsEnvelope(request.body);
    if (!envelope) throw new BadRequestException('Not an SNS message');
    if (!this.topicArn) throw new ServiceUnavailableException('SES events are not configured');
    if (envelope.TopicArn !== this.topicArn) throw new ForbiddenException('Unexpected topic');
    if (!(await this.verifier.verify(envelope))) {
      throw new ForbiddenException('Invalid SNS signature');
    }

    if (envelope.Type === 'SubscriptionConfirmation') {
      if (!isSnsUrl(envelope.SubscribeURL)) throw new BadRequestException('Invalid SubscribeURL');
      const response = await fetch(envelope.SubscribeURL!, {
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (!response.ok) {
        throw new ServiceUnavailableException(`Subscription confirmation failed: ${response.status}`);
      }
      this.logger.log(`Confirmed SNS subscription to ${envelope.TopicArn}`);
      return { status: 'confirmed' };
    }

    if (envelope.Type === 'UnsubscribeConfirmation') {
      this.logger.warn(`SNS subscription to ${envelope.TopicArn} was removed`);
      return { status: 'unsubscribed' };
    }

    const event = parseSesEvent(envelope.Message);
    if (!event) {
      this.logger.warn(`Ignored SNS message ${envelope.MessageId}: not an SES email event`);
      return { status: 'ignored' };
    }
    return { status: await this.analytics.ingest(event) };
  }
}
