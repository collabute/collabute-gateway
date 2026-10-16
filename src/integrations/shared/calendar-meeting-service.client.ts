import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import type { CalendarProvider } from '@/database/schema';

const FORWARD_TIMEOUT_MS = 8_000;

export interface BookingWebhookForward {
  provider: 'calendly' | 'calcom';
  connectionId: string;
  userId: string;
  organizationId: string | null;
  payload: unknown;
}

/**
 * Internal calls from the gateway to meeting-service's calendar module for the
 * providers whose credentials live here (CalDAV, Calendly, Cal.com).
 */
@Injectable()
export class CalendarMeetingServiceClient {
  private readonly logger = new Logger(CalendarMeetingServiceClient.name);

  constructor(private readonly config: ConfigService) {}

  async registerWatch(
    userId: string,
    organizationId: string | null | undefined,
    provider: CalendarProvider,
  ): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/calendar/internal/register-watch`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          userId,
          organizationId: organizationId ?? undefined,
          provider,
        }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service ${provider} activation failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to activate ${provider} calendar for user ${userId}: ${this.describe(error)}`,
      );
    }
  }

  async cleanup(
    userId: string,
    provider: CalendarProvider,
    extra: Record<string, string> = {},
  ): Promise<void> {
    try {
      const response = await fetch(`${this.baseUrl}/calendar/internal/cleanup`, {
        method: 'POST',
        headers: { ...this.headers(), 'x-user-id': userId },
        body: JSON.stringify({ userId, provider, ...extra }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service ${provider} cleanup failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to clean up ${provider} calendar data for user ${userId}: ${this.describe(error)}`,
      );
    }
  }

  /** Returns true when meeting-service accepted the webhook. */
  async forwardBookingWebhook(body: BookingWebhookForward): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/calendar/internal/booking-webhook`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(
          `Meeting-service ${body.provider} booking webhook rejected: ${response.status}`,
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to forward ${body.provider} booking webhook for connection ${body.connectionId}: ${this.describe(error)}`,
      );
      return false;
    }
  }

  private get baseUrl(): string {
    return (this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001').replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (internalKey) headers['x-internal-service-key'] = internalKey;
    return headers;
  }

  private describe(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
