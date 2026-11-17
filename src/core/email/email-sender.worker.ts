import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { emailLog, users, type UserNotificationType } from '@/database/schema';
import { isUniqueViolation } from '@/database/pg-error.util';
import { signPreferenceToken } from './preference-token';
import { formatEmailFromHeader } from './email-from';
import { kebabTemplateName, MailerService } from './mailer.service';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import { DigestEmail } from './templates/digest-email';
import type { TransactionalEmailKind } from './transactional-templates.registry';
import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';

export interface EmailSendEventData {
  kind: 'notification' | 'digest' | 'transactional';
  transactionalKind?: TransactionalEmailKind;
  dedupeKey: string;
  userId: string;
  organizationId?: string;
  notificationType?: UserNotificationType;
  category?: string;
  title: string;
  description?: string;
  actionUrl?: string;
  sourceId?: string;
  metadata?: Record<string, unknown>;
  items?: { title: string; description?: string | null }[];
  /** Overrides the user lookup. Used for internal alerts that must not go to the user. */
  to?: string;
  /** Overrides the default From header, e.g. for personal notes from the founder. */
  from?: string;
  replyTo?: string;
}

@Injectable()
export class EmailSenderWorker {
  private readonly logger = new Logger(EmailSenderWorker.name);
  private readonly fromHeader: string;
  private preferenceSecretWarningLogged = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly mailer: MailerService,
  ) {
    this.fromHeader = formatEmailFromHeader(
      this.configService.get('EMAIL_FROM_ADDRESS'),
      this.configService.get('EMAIL_FROM_NAME'),
    );
  }

  /**
   * Whether the SES mailer is configured. The Inngest workflow checks this
   * BEFORE claiming a dedupe slot so a misconfigured window (no
   * EMAIL_FROM_ADDRESS) doesn't permanently burn the dedupe key for an email
   * that was never actually sent.
   */
  isSenderConfigured(): boolean {
    return this.mailer.isConfigured();
  }

  async claimDedupeSlot(data: EmailSendEventData): Promise<{ claimed: boolean; logId?: string }> {
    try {
      const [row] = await this.drizzle.db
        .insert(emailLog)
        .values({
          userId: data.userId,
          organizationId: data.organizationId,
          dedupeKey: data.dedupeKey,
          notificationType: data.notificationType,
          category: data.category,
          status: 'PENDING',
        })
        .returning();

      return row ? { claimed: true, logId: row.id } : { claimed: false };
    } catch (err) {
      if (isUniqueViolation(err)) return { claimed: false };
      throw err;
    }
  }

  async renderAndSend(data: EmailSendEventData, logId: string): Promise<void> {
    if (!this.mailer.isConfigured()) {
      this.logger.warn('Email send skipped: mailer not configured (EMAIL_FROM_ADDRESS unset)');
      return;
    }

    const recipientEmail = data.to ?? (await this.resolveRecipient(data.userId))?.email;
    if (!recipientEmail) {
      await this.updateLog(logId, 'FAILED', { error: 'Recipient user not found' });
      return;
    }

    // Internal alerts carry an explicit recipient. Do not mint a preference
    // token for the new user and put it in that inbox.
    const preferenceUrl = data.to ? undefined : await this.buildPreferenceUrl(data.userId);
    const { subject, react } = this.buildEmail(data, preferenceUrl);

    // A send error propagates without marking the log: it stays PENDING and
    // the Inngest step retries. `markSendFailed` (called from the workflow's
    // onFailure hook once retries are exhausted) is the only place that
    // writes a final FAILED status, so the row doesn't bounce between
    // states across retry attempts.
    const { messageId } = await this.mailer.send({
      from: data.from ?? this.fromHeader,
      replyTo: data.replyTo,
      to: recipientEmail,
      subject,
      react,
      template: templateNameFor(data),
      userId: data.userId,
      organizationId: data.organizationId,
    });

    // The column predates the move to SES; it now holds the SES MessageId.
    await this.updateLog(logId, 'SENT', { resendMessageId: messageId });
  }

  async markSendFailed(dedupeKey: string, errorMessage: string): Promise<void> {
    await this.drizzle.db
      .update(emailLog)
      .set({ status: 'FAILED', error: errorMessage })
      .where(eq(emailLog.dedupeKey, dedupeKey));
  }

  private buildEmail(
    data: EmailSendEventData,
    preferenceUrl: string | undefined,
  ): { subject: string; react: ReactElement } {
    if (data.kind === 'digest') {
      return {
        subject: data.title,
        react: DigestEmail({ heading: data.title, items: data.items ?? [], preferenceUrl }),
      };
    }

    if (data.kind === 'transactional') {
      const transactionalTemplate = data.transactionalKind
        ? TRANSACTIONAL_TEMPLATES[data.transactionalKind]
        : undefined;
      if (!transactionalTemplate) {
        throw new Error(`No transactional email template registered for ${data.transactionalKind}`);
      }
      return transactionalTemplate(data, preferenceUrl);
    }

    const template = data.notificationType ? EMAIL_TEMPLATES[data.notificationType] : undefined;
    if (!template) {
      throw new Error(`No email template registered for ${data.notificationType}`);
    }

    return template(
      {
        userId: data.userId,
        organizationId: data.organizationId,
        type: data.notificationType!,
        category: data.category,
        title: data.title,
        description: data.description,
        actionUrl: data.actionUrl,
        sourceId: data.sourceId,
        metadata: data.metadata,
      },
      preferenceUrl,
    );
  }

  private async buildPreferenceUrl(userId: string): Promise<string | undefined> {
    const secret = this.configService.get('EMAIL_PREFERENCE_TOKEN_SECRET');
    if (!secret) {
      // EMAIL_PREFERENCE_TOKEN_SECRET is optional at boot (config.types.ts),
      // so this is reachable in production. Degrade gracefully: skip the
      // preference-management link rather than failing (and retrying) every
      // single email send.
      if (!this.preferenceSecretWarningLogged) {
        this.preferenceSecretWarningLogged = true;
        this.logger.warn(
          'EMAIL_PREFERENCE_TOKEN_SECRET is not configured -- sending emails without a preference-management link',
        );
      }
      return undefined;
    }
    const token = await signPreferenceToken(userId, secret);
    return `${this.configService.get('BACKEND_URL')}/email-preferences?token=${token}`;
  }

  private async resolveRecipient(
    userId: string,
  ): Promise<{ email: string; name: string | null } | null> {
    const [row] = await this.drizzle.db
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    return row ?? null;
  }

  private async updateLog(
    logId: string,
    status: 'SENT' | 'FAILED',
    extra: { resendMessageId?: string; error?: string },
  ): Promise<void> {
    await this.drizzle.db
      .update(emailLog)
      .set({ status, ...extra })
      .where(eq(emailLog.id, logId));
  }
}

/** The template name the admin email analytics groups this email under. */
export function templateNameFor(data: EmailSendEventData): string {
  if (data.kind === 'digest') return 'digest';
  const kind = data.kind === 'transactional' ? data.transactionalKind : data.notificationType;
  return kind ? kebabTemplateName(kind) : data.kind;
}
