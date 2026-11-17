import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import { DrizzleService } from '@/database/drizzle.service';
import { supportRequestReplies, supportRequests } from '@/database/schema';
import {
  SUPPORT_EMAIL,
  SUPPORT_FROM_ADDRESS,
  SUPPORT_FROM_NAME,
  supportNoticeMessage,
  supportReplyMessage,
} from './support-request-message';
import type { CreateSupportRequestInput } from './support-requests.types';

const ADMIN_LIST_LIMIT = 200;

@Injectable()
export class SupportRequestsService {
  private readonly logger = new Logger(SupportRequestsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly mailer: MailerService,
  ) {}

  /**
   * Saves the request, then tells the team inbox. The admin page reads the saved
   * row, so a failed notice is logged rather than shown to the person writing in.
   */
  async createRequest(input: CreateSupportRequestInput): Promise<'created'> {
    if (input.website.trim().length > 0) {
      return 'created';
    }

    const [created] = await this.drizzle.db
      .insert(supportRequests)
      .values({
        type: input.type,
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        description: input.description.trim(),
      })
      .returning();

    if (!created) {
      throw new ServiceUnavailableException('We could not submit your request right now.');
    }

    if (!this.mailer.isConfigured()) {
      this.logger.error(`Support notice for ${created.id} not sent: mailer is not configured`);
      return 'created';
    }

    const notice = supportNoticeMessage({ ...created, adminUrl: `${this.landingUrl()}/admin` });
    try {
      await this.mailer.send({
        from: formatEmailFromHeader(
          this.configService.get('EMAIL_FROM_ADDRESS'),
          this.configService.get('EMAIL_FROM_NAME'),
        ),
        to: SUPPORT_EMAIL,
        replyTo: created.email,
        subject: notice.subject,
        text: notice.text,
        template: 'support-notice',
        tags: [
          { name: 'source', value: 'support-form' },
          { name: 'request_type', value: created.type },
        ],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown email error';
      this.logger.error(`Support notice for ${created.id} failed: ${message}`);
    }

    return 'created';
  }

  async adminOverview() {
    const requests = await this.drizzle.db
      .select()
      .from(supportRequests)
      .orderBy(desc(supportRequests.createdAt))
      .limit(ADMIN_LIST_LIMIT);

    const replies =
      requests.length === 0
        ? []
        : await this.drizzle.db
            .select()
            .from(supportRequestReplies)
            .where(
              inArray(
                supportRequestReplies.supportRequestId,
                requests.map((request) => request.id),
              ),
            )
            .orderBy(asc(supportRequestReplies.createdAt));

    return {
      requests: requests.map((request) => ({
        id: request.id,
        type: request.type,
        name: request.name,
        email: request.email,
        description: request.description,
        status: request.status === 'answered' ? 'answered' : 'open',
        answeredAt: request.answeredAt?.toISOString() ?? null,
        createdAt: request.createdAt.toISOString(),
        replies: replies
          .filter((reply) => reply.supportRequestId === request.id)
          .map((reply) => ({
            id: reply.id,
            body: reply.body,
            sentBy: reply.sentBy,
            createdAt: reply.createdAt.toISOString(),
          })),
      })),
    };
  }

  /** Emails the answer from the team inbox, with a copy to it, and records it on the request. */
  async reply(id: string, message: string, sentBy: string) {
    const [request] = await this.drizzle.db
      .select()
      .from(supportRequests)
      .where(eq(supportRequests.id, id))
      .limit(1);
    if (!request) {
      throw new NotFoundException('Support request not found.');
    }

    if (!this.mailer.isConfigured()) {
      throw new ServiceUnavailableException('The reply could not be sent.');
    }

    const email = supportReplyMessage({ ...request, message });
    let messageId: string;
    try {
      ({ messageId } = await this.mailer.send({
        from: formatEmailFromHeader(SUPPORT_FROM_ADDRESS, SUPPORT_FROM_NAME),
        to: request.email,
        bcc: SUPPORT_EMAIL,
        replyTo: SUPPORT_EMAIL,
        subject: email.subject,
        text: email.text,
        template: 'support-reply',
        tags: [
          { name: 'source', value: 'support-reply' },
          { name: 'request_type', value: request.type },
        ],
      }));
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown email error';
      this.logger.error(`Support reply for ${id} failed: ${reason}`);
      throw new ServiceUnavailableException('The reply could not be sent.');
    }

    const answeredAt = new Date();
    const [reply] = await this.drizzle.db
      .insert(supportRequestReplies)
      .values({
        supportRequestId: id,
        body: message.trim(),
        sentBy,
        // The column predates the move to SES; it now holds the SES MessageId.
        resendEmailId: messageId,
        createdAt: answeredAt,
      })
      .returning();
    await this.drizzle.db
      .update(supportRequests)
      .set({ status: 'answered', answeredAt })
      .where(eq(supportRequests.id, id));

    return {
      id: reply?.id ?? null,
      status: 'answered' as const,
      answeredAt: answeredAt.toISOString(),
    };
  }

  private landingUrl(): string {
    return (this.configService.get('LANDING_URL') ?? 'https://collabute.ai').replace(/\/+$/, '');
  }
}
