import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { InboxService } from '@/product/inbox/inbox.service';
import { resolveUserOrganizationId } from '@/identity/organization/resolve-user-organization';
import { recordAutomationEvent } from '@/core/email/composer/automation-events';

export type IntegrationName =
  | 'google'
  | 'gmail'
  | 'microsoft'
  | 'notion'
  | 'caldav'
  | 'calendly'
  | 'calcom';

const INTEGRATION_LABELS: Record<IntegrationName, string> = {
  google: 'Google Calendar',
  gmail: 'Gmail',
  microsoft: 'Outlook Calendar',
  notion: 'Notion',
  caldav: 'CalDAV calendar',
  calendly: 'Calendly',
  calcom: 'Cal.com',
};

type IntegrationEventType = 'INTEGRATION_CONNECTED' | 'INTEGRATION_DISCONNECTED';

@Injectable()
export class IntegrationNotificationService {
  private readonly logger = new Logger(IntegrationNotificationService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inbox: InboxService,
  ) {}

  notifyConnected(userId: string, integration: IntegrationName): void {
    const label = INTEGRATION_LABELS[integration];
    void recordAutomationEvent(
      this.drizzle.db,
      {
        name: 'integration.connected',
        userId,
        data: { integration_name: label },
        dedupeKey: `integration.connected:${userId}:${integration}:${Math.floor(Date.now() / 60_000)}`,
      },
      this.logger,
    );
    void this.send(
      userId,
      integration,
      'INTEGRATION_CONNECTED',
      `${label} connected`,
      `Your ${label} account is now connected to Collabute.`,
    );
  }

  notifyDisconnected(userId: string, integration: IntegrationName): void {
    const label = INTEGRATION_LABELS[integration];
    void this.send(
      userId,
      integration,
      'INTEGRATION_DISCONNECTED',
      `${label} disconnected`,
      `Your ${label} account was disconnected from Collabute. Reconnect it in Settings to keep using it.`,
    );
  }

  private async send(
    userId: string,
    integration: IntegrationName,
    type: IntegrationEventType,
    title: string,
    description: string,
  ): Promise<void> {
    try {
      const organizationId = await resolveUserOrganizationId(this.drizzle, userId);
      if (!organizationId) {
        this.logger.warn(
          `Skipped ${type} notification for user ${userId}: no organization membership found`,
        );
        return;
      }

      await this.inbox.create({
        userId,
        organizationId,
        type,
        category: 'INTEGRATIONS',
        title,
        description,
        sourceType: 'SYSTEM',
        metadata: { integration },
      });
    } catch (error) {
      this.logger.error(
        `Failed to send ${type} notification for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
