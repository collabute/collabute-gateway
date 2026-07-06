import { Injectable } from '@nestjs/common';
import { InngestService } from '@/jobs/inngest/inngest.service';
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import type { TransactionalEmailKind } from './transactional-templates.registry';

const EMAIL_SEND_EVENT = 'notification/email.send';

@Injectable()
export class EmailService {
  constructor(private readonly inngestService: InngestService) {}

  async sendForNotification(input: CreateNotificationInput): Promise<void> {
    if (!EMAIL_TEMPLATES[input.type]) return;

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'notification',
        dedupeKey: `notification:${input.userId}:${input.type}:${input.sourceId ?? input.title}`,
        userId: input.userId,
        organizationId: input.organizationId,
        notificationType: input.type,
        category: input.category,
        title: input.title,
        description: input.description,
        actionUrl: input.actionUrl,
        sourceId: input.sourceId,
        metadata: input.metadata,
      },
    });
  }

  async sendDigestEmail(input: {
    userId: string;
    organizationId: string;
    category: string;
    title: string;
    items: { title: string; description?: string | null }[];
  }): Promise<void> {
    const hourBucket = new Date().toISOString().slice(0, 13);

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'digest',
        dedupeKey: `digest:${input.userId}:${input.category}:${hourBucket}`,
        userId: input.userId,
        organizationId: input.organizationId,
        category: input.category,
        title: input.title,
        items: input.items,
      },
    });
  }

  async sendTransactional(input: {
    userId: string;
    organizationId?: string;
    transactionalKind: TransactionalEmailKind;
    dedupeKey: string;
    title: string;
    description?: string;
    actionUrl?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'transactional',
        dedupeKey: input.dedupeKey,
        userId: input.userId,
        organizationId: input.organizationId,
        transactionalKind: input.transactionalKind,
        title: input.title,
        description: input.description,
        actionUrl: input.actionUrl,
        metadata: input.metadata,
      },
    });
  }
}
