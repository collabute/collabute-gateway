import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createElement } from 'react';
import { and, eq, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { MailerService } from '@/core/email/mailer.service';
import { MeetingRecapEmail, meetingRecapPlainText } from '@/core/email/templates/meeting-recap';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import {
  isAllowedRecapLink,
  recapFromHeader,
  recapSubject,
  type RecapEmailInput,
} from './meeting-recap-email';
import { MeetingTrailService } from './meeting-trail.service';

/** Per sender, per hour: recap emails sent, and people they went to. */
export const RECAP_SENDS_PER_HOUR = 10;
export const RECAP_RECIPIENTS_PER_HOUR = 100;
const RATE_WINDOW_SECONDS = 60 * 60;

const UNTITLED_MEETING = 'Untitled meeting';

export interface SendRecapRequest extends RecapEmailInput {
  meetingId: string;
  organizationId: string;
  user: RequestUser;
}

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/**
 * Sends a meeting recap the user wrote as a branded Collabute email, from our
 * domain with the user as Reply-To, and notes it on the meeting trail.
 */
@Injectable()
export class MeetingRecapEmailService {
  private readonly logger = new Logger(MeetingRecapEmailService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly mailer: MailerService,
    private readonly redis: RedisService,
    private readonly configService: ConfigService,
    private readonly meetingTrail: MeetingTrailService,
  ) {}

  async send(request: SendRecapRequest): Promise<{ success: true; sent: number }> {
    const { user, organizationId, to, message } = request;

    const linkUrl = request.linkUrl || undefined;
    if (linkUrl && !isAllowedRecapLink(linkUrl, this.configService.get('SHARE_BASE_URL'))) {
      throw new BadRequestException({
        code: 'RECAP_LINK_NOT_ALLOWED',
        message: 'Only Collabute meeting share links can go in a recap email.',
      });
    }

    const meeting = await this.assertCanShare(request);

    const fromAddress = this.configService.get('EMAIL_FROM_ADDRESS')?.trim();
    if (!fromAddress || !this.mailer.isConfigured()) {
      throw new ServiceUnavailableException({
        code: 'EMAIL_NOT_CONFIGURED',
        message: 'Email sending is not set up.',
      });
    }

    await this.consumeRateLimit(user.id, to.length);

    const meetingTitle = meeting.title?.trim() || UNTITLED_MEETING;
    const senderName = user.name?.trim() || user.email.split('@')[0] || user.email;
    const props = { meetingTitle, senderName, message, linkUrl };

    let messageId: string;
    try {
      ({ messageId } = await this.mailer.send({
        from: recapFromHeader(senderName, fromAddress),
        replyTo: user.email,
        to,
        subject: recapSubject(meetingTitle),
        react: createElement(MeetingRecapEmail, props),
        text: meetingRecapPlainText(props),
        tags: [{ name: 'kind', value: 'meeting_recap' }],
        template: 'meeting-recap',
        userId: user.id,
        organizationId,
      }));
    } catch (error) {
      this.logger.error(
        `Recap email for meeting ${request.meetingId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException({
        code: 'RECAP_EMAIL_SEND_FAILED',
        message: 'The recap email could not be sent. Try again in a moment.',
      });
    }

    // The email is out. A failed trail write is logged, not thrown, so the app
    // doesn't offer a retry that would send it twice.
    try {
      await this.meetingTrail.insertEmailShares({
        meetingId: request.meetingId,
        organizationId,
        userId: user.id,
        recipients: to,
        externalRef: messageId,
      });
    } catch (error) {
      this.logger.warn(
        `Recap email ${messageId} sent but not added to the trail: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return { success: true, sent: to.length };
  }

  /**
   * The same rule meeting-service uses for viewerAccess.canShare: a
   * participant (creator, matched participant or invitee email) who created
   * the meeting or is a workspace admin or owner. Meetings the user can't see
   * at all are 404.
   */
  private async assertCanShare({ meetingId, organizationId, user }: SendRecapRequest) {
    const email = user.email.trim().toLowerCase();
    const [meeting] = await this.drizzle.db
      .select({
        id: meetings.id,
        title: meetings.title,
        createdBy: meetings.createdBy,
        accessible: buildMeetingAccessCondition({ userId: user.id, organizationId }),
        participant: sql<boolean>`(
          ${meetings.createdBy} = ${user.id}
          or exists (
            select 1
            from meeting_participants mp
            where mp.meeting_id = ${meetings.id}
              and (mp.matched_user_id = ${user.id} or lower(mp.email) = ${email})
          )
        )`,
      })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.organizationId, organizationId)))
      .limit(1);

    if (!meeting?.accessible) {
      throw new NotFoundException({ code: 'MEETING_NOT_FOUND', message: 'Meeting not found' });
    }

    const role = user.membership?.role;
    const canShare =
      Boolean(meeting.participant) &&
      (meeting.createdBy === user.id || role === 'admin' || role === 'owner');
    if (!canShare) {
      throw new ForbiddenException({
        code: 'MEETING_SHARE_DENIED',
        message: 'Only the meeting owner or a workspace admin can share this meeting.',
      });
    }
    return meeting;
  }

  /**
   * Fixed hourly windows in Redis. Without Redis, production refuses to send
   * rather than send unmetered; other environments carry on.
   */
  private async consumeRateLimit(userId: string, recipients: number): Promise<void> {
    const production = this.configService.isProduction;
    if (!this.redis.isAvailable()) {
      if (production) throw this.limiterUnavailable();
      return;
    }

    const key = hashIdentifier(userId);
    try {
      const [sends, people] = await Promise.all([
        this.redis.consumeFixedWindow(
          `meeting-recap:sends:${key}`,
          RECAP_SENDS_PER_HOUR,
          RATE_WINDOW_SECONDS,
        ),
        this.redis.consumeFixedWindow(
          `meeting-recap:recipients:${key}`,
          RECAP_RECIPIENTS_PER_HOUR,
          RATE_WINDOW_SECONDS,
          recipients,
        ),
      ]);
      const denied = [sends, people].filter((limit) => !limit.allowed);
      if (denied.length > 0) {
        throw new HttpException(
          {
            code: 'RECAP_EMAIL_RATE_LIMITED',
            message: 'You have sent a lot of recap emails. Try again later.',
            retryAfterSeconds: Math.max(...denied.map((limit) => limit.retryAfterSeconds)),
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Recap email limiter failed code=RATE_LIMIT_UNAVAILABLE');
      if (production) throw this.limiterUnavailable();
    }
  }

  private limiterUnavailable() {
    return new ServiceUnavailableException({
      code: 'RATE_LIMIT_UNAVAILABLE',
      message: 'Recap emails are unavailable right now.',
    });
  }
}
