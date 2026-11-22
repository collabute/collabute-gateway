import { Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { emailEvents, emailMessageBodies, emailMessages } from '@/database/schema';
import { normalizeAddress, rollUpEvents, type CampaignSend, type NormalizedSesEvent } from './ses-event';

/** Rendered HTML can hold customer meeting content, so it is kept this long and no longer. */
export const EMAIL_HTML_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecordSentInput {
  sesMessageId: string;
  template: string;
  subject: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  userId?: string | null;
  organizationId?: string | null;
  tags?: Record<string, string>;
  html?: string;
  sentAt?: Date;
}

type Tx = Parameters<Parameters<DrizzleService['db']['transaction']>[0]>[0];

@Injectable()
export class EmailAnalyticsService {
  private readonly logger = new Logger(EmailAnalyticsService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  /** Records an email SES accepted, with its HTML for the preview window. */
  async recordSent(input: RecordSentInput): Promise<void> {
    const sentAt = input.sentAt ?? new Date();
    await this.drizzle.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(emailMessages)
        .values({
          sesMessageId: input.sesMessageId,
          template: input.template,
          subject: input.subject,
          fromAddress: input.from,
          toAddresses: input.to.map(normalizeAddress),
          ccAddresses: (input.cc ?? []).map(normalizeAddress),
          bccAddresses: (input.bcc ?? []).map(normalizeAddress),
          userId: input.userId ?? null,
          organizationId: input.organizationId ?? null,
          tags: input.tags ?? {},
          sentAt,
        })
        .onConflictDoNothing({ target: emailMessages.sesMessageId })
        .returning({ id: emailMessages.id });
      if (!row) return;

      if (input.html) {
        await tx.insert(emailMessageBodies).values({
          messageId: row.id,
          html: input.html,
          expiresAt: new Date(sentAt.getTime() + EMAIL_HTML_RETENTION_DAYS * DAY_MS),
        });
      }

      // SES can publish the Send event before this insert commits.
      const adopted = await tx
        .update(emailEvents)
        .set({ messageId: row.id })
        .where(and(eq(emailEvents.sesMessageId, input.sesMessageId), isNull(emailEvents.messageId)))
        .returning({ id: emailEvents.id });
      if (adopted.length > 0) await this.recompute(tx, row.id);
    });
  }

  /**
   * Stores one SES event and refreshes its message's roll-up. Idempotent: a
   * redelivered event (same payload) is reported as a duplicate and changes nothing.
   */
  async ingest(event: NormalizedSesEvent): Promise<'stored' | 'duplicate'> {
    return this.drizzle.db.transaction(async (tx) => {
      // Locks the message so concurrent events for it roll up one at a time.
      const [message] = await tx
        .select({ id: emailMessages.id })
        .from(emailMessages)
        .where(eq(emailMessages.sesMessageId, event.sesMessageId))
        .limit(1)
        .for('update');
      const createdId =
        !message && event.campaign ? await this.recordCampaignSend(tx, event, event.campaign) : null;
      const messageId = message?.id ?? createdId;

      const [inserted] = await tx
        .insert(emailEvents)
        .values({
          messageId,
          sesMessageId: event.sesMessageId,
          dedupeKey: event.dedupeKey,
          type: event.type,
          occurredAt: event.occurredAt,
          recipients: event.recipients,
          link: event.link,
          ipAddress: event.ipAddress,
          userAgent: event.userAgent,
          details: event.details,
        })
        .onConflictDoNothing({ target: emailEvents.dedupeKey })
        .returning({ id: emailEvents.id });
      if (!inserted) return 'duplicate';

      if (createdId) {
        await tx
          .update(emailEvents)
          .set({ messageId: createdId })
          .where(and(eq(emailEvents.sesMessageId, event.sesMessageId), isNull(emailEvents.messageId)));
      }
      if (messageId) await this.recompute(tx, messageId);
      return 'stored';
    });
  }

  /** Deletes rendered HTML past its retention. Metadata and events stay. */
  async purgeExpiredBodies(now = new Date()): Promise<number> {
    const deleted = await this.drizzle.db
      .delete(emailMessageBodies)
      .where(lte(emailMessageBodies.expiresAt, now))
      .returning({ messageId: emailMessageBodies.messageId });
    if (deleted.length > 0) this.logger.log(`Purged ${deleted.length} expired email bodies`);
    return deleted.length;
  }

  /**
   * Campaign emails are sent straight through SES, outside MailerService, so
   * their Send event is the first the gateway hears of them.
   */
  private async recordCampaignSend(
    tx: Tx,
    event: NormalizedSesEvent,
    campaign: CampaignSend,
  ): Promise<string> {
    const [row] = await tx
      .insert(emailMessages)
      .values({
        sesMessageId: event.sesMessageId,
        template: campaign.template,
        subject: campaign.subject,
        fromAddress: campaign.from,
        toAddresses: event.recipients,
        tags: campaign.tags,
        sentAt: event.occurredAt,
      })
      .onConflictDoNothing({ target: emailMessages.sesMessageId })
      .returning({ id: emailMessages.id });
    if (row) return row.id;
    const [existing] = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(eq(emailMessages.sesMessageId, event.sesMessageId))
      .limit(1);
    return existing!.id;
  }

  private async recompute(tx: Tx, messageId: string): Promise<void> {
    const events = await tx
      .select({ type: emailEvents.type, occurredAt: emailEvents.occurredAt, details: emailEvents.details })
      .from(emailEvents)
      .where(eq(emailEvents.messageId, messageId))
      .orderBy(asc(emailEvents.occurredAt));
    await tx
      .update(emailMessages)
      .set({ ...rollUpEvents(events), updatedAt: new Date() })
      .where(eq(emailMessages.id, messageId));
  }
}
