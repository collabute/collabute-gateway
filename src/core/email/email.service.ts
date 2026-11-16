import { Injectable } from '@nestjs/common';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { FOUNDER_OUTREACH_EVENT } from '@/jobs/inngest/inngest.types';
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import type { TransactionalEmailKind } from './transactional-templates.registry';

const EMAIL_SEND_EVENT = 'notification/email.send';

@Injectable()
export class EmailService {
  constructor(private readonly inngestService: InngestService) {}

  // `notificationId` is the just-created `userNotifications` row id: it
  // uniquely identifies this notification *instance*, so the dedupe key
  // only guards against reprocessing the same event (e.g. an Inngest retry)
  // rather than blocking every subsequent notification of the same
  // type/source (recurring TASK_UPDATED, TASK_COMMENTED, etc. must each get
  // their own email).
  async sendForNotification(input: CreateNotificationInput, notificationId: string): Promise<void> {
    if (!EMAIL_TEMPLATES[input.type]) return;

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'notification',
        dedupeKey: `notification:${input.userId}:${input.type}:${notificationId}`,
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
    category?: string;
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
        category: input.category,
        title: input.title,
        description: input.description,
        actionUrl: input.actionUrl,
        metadata: input.metadata,
      },
    });
  }

  async notifyNewRegistration(input: {
    userId: string;
    email: string;
    name: string | null;
    notifyEmail: string;
  }): Promise<void> {
    const displayName = input.name?.trim() || 'A new user';

    await this.inngestService.send({
      name: EMAIL_SEND_EVENT,
      data: {
        kind: 'transactional',
        transactionalKind: 'NEW_USER_REGISTERED',
        dedupeKey: `signup:${input.userId}`,
        userId: input.userId,
        to: input.notifyEmail,
        title: 'New user registered',
        description: `${displayName} (${input.email}) just registered on Collabute.`,
      },
    });
  }

  async startFounderOutreach(userId: string): Promise<void> {
    await this.inngestService.send({
      name: FOUNDER_OUTREACH_EVENT,
      id: `founder-outreach:${userId}`,
      data: { userId },
    });
  }
}
