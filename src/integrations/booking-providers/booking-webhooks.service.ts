import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import type { BookingProvider } from '@/database/schema';
import { CalendarMeetingServiceClient } from '@/integrations/shared/calendar-meeting-service.client';
import { BookingConnectionsService } from './booking-connections.service';
import { verifyCalcomSignature, verifyCalendlySignature } from './booking-webhook-signature.util';

@Injectable()
export class BookingWebhooksService {
  private readonly logger = new Logger(BookingWebhooksService.name);

  constructor(
    private readonly connections: BookingConnectionsService,
    private readonly meetingService: CalendarMeetingServiceClient,
    private readonly config: ConfigService,
  ) {}

  async handle(input: {
    provider: BookingProvider;
    connectionId: string | undefined;
    rawBody: Buffer | undefined;
    signatureHeader: string | undefined;
  }): Promise<{ received: true }> {
    if (!input.connectionId) {
      throw new BadRequestException('connection is required');
    }
    if (!input.rawBody) {
      throw new BadRequestException('Missing webhook body');
    }

    const connection = await this.connections.getConnectionById(input.connectionId, input.provider);
    if (!connection) {
      throw new NotFoundException('Unknown booking connection');
    }

    const secret = this.connections.decryptWebhookSecret(connection);
    const verified =
      input.provider === 'calendly'
        ? verifyCalendlySignature({
            header: input.signatureHeader,
            rawBody: input.rawBody,
            signingKeys: [secret, this.config.get('CALENDLY_WEBHOOK_SIGNING_KEY')].filter(
              (key): key is string => Boolean(key),
            ),
          })
        : verifyCalcomSignature({
            header: input.signatureHeader,
            rawBody: input.rawBody,
            secret,
          });

    if (!verified) {
      this.logger.warn(`Rejected ${input.provider} webhook for connection ${connection.id}`);
      throw new UnauthorizedException('Invalid webhook signature');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(input.rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Webhook body is not valid JSON');
    }

    const accepted = await this.meetingService.forwardBookingWebhook({
      provider: input.provider,
      connectionId: connection.id,
      userId: connection.userId,
      organizationId: connection.organizationId,
      payload,
    });

    // A non-2xx makes the provider retry delivery later.
    if (!accepted) {
      throw new ServiceUnavailableException('Booking webhook could not be processed');
    }

    return { received: true };
  }
}
