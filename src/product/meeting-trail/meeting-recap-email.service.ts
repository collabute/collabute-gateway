import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createElement } from 'react';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { MailerService } from '@/core/email/mailer.service';
import { MeetingRecapEmail, meetingRecapPlainText } from '@/core/email/templates/meeting-recap';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import {
  buildShareUrl,
  recapFromHeader,
  recapSubject,
  type RecapEmailInput,
} from './meeting-recap-email';
import { meetingShareLinksReadModel } from './meeting-share-links.read-model';
import { MeetingTrailService } from './meeting-trail.service';

/** Per sender, per hour: recap emails sent, and people they went to. */
export const RECAP_SENDS_PER_HOUR = 10;
export const RECAP_RECIPIENTS_PER_HOUR = 100;
/** Per workspace, per day: people recap emails went to. */
export const RECAP_ORG_RECIPIENTS_PER_DAY = 300;
const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/** Recipients are sent to this many at a time, one message each. */
const SEND_CONCURRENCY = 5;

const UNTITLED_MEETING = 'Untitled meeting';

export interface SendRecapRequest extends RecapEmailInput {
  meetingId: string;
  organizationId: string;
  user: RequestUser;
}

export interface SendRecapResult {
  success: true;
  /** Recipients the email went to. */
  sent: number;
  /** Recipients it could not be sent to. */
  failed: string[];
}

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Sends a meeting recap the user wrote as a branded Collabute email, from our
 * domain with the user as Reply-To, one message per recipient, and notes each
 * sent one on the meeting trail.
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

  async send(request: SendRecapRequest): Promise<SendRecapResult> {
    const { user, organizationId, to, message } = request;

    // users.email_verified. JIT provisioning writes true for every WorkOS
    // user, so this only stops rows explicitly marked unverified.
    if (user.emailVerified === false) {
      throw new ForbiddenException({
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email address before sending recap emails.',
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

    const linkUrl = request.includeLink ? await this.activeShareUrl(request) : undefined;

    await this.consumeRateLimit(user.id, organizationId, to.length);

    const meetingTitle = meeting.title?.trim() || UNTITLED_MEETING;
    const senderName = user.name?.trim() || user.email.split('@')[0] || user.email;
    const props = { meetingTitle, senderName, message, linkUrl };
    const shared = {
      from: recapFromHeader(senderName, fromAddress),
      replyTo: user.email,
      subject: recapSubject(meetingTitle),
      react: createElement(MeetingRecapEmail, props),
      text: meetingRecapPlainText(props),
      tags: [{ name: 'kind', value: 'meeting_recap' }],
      template: 'meeting-recap',
      userId: user.id,
      organizationId,
    };

    // One message per recipient, so nobody sees who else got it.
    const delivered: { address: string; externalRef: string }[] = [];
    const failed: string[] = [];
    for (let index = 0; index < to.length; index += SEND_CONCURRENCY) {
      const batch = to.slice(index, index + SEND_CONCURRENCY);
      const results = await Promise.allSettled(
        batch.map((recipient) => this.mailer.send({ ...shared, to: [recipient] })),
      );
      results.forEach((result, position) => {
        const address = batch[position];
        if (result.status === 'fulfilled') {
          delivered.push({ address, externalRef: result.value.messageId });
        } else {
          failed.push(address);
          this.logger.error(
            `Recap email for meeting ${request.meetingId} failed for one recipient: ${errorMessage(result.reason)}`,
          );
        }
      });
    }

    if (delivered.length === 0) {
      throw new ServiceUnavailableException({
        code: 'RECAP_EMAIL_SEND_FAILED',
        message: 'The recap email could not be sent. Try again in a moment.',
      });
    }

    // The emails are out. A failed trail write is logged, not thrown, so the
    // app doesn't offer a retry that would send them twice.
    try {
      await this.meetingTrail.insertEmailShares({
        meetingId: request.meetingId,
        organizationId,
        userId: user.id,
        recipients: delivered,
      });
    } catch (error) {
      this.logger.warn(
        `Recap email for meeting ${request.meetingId} sent but not added to the trail: ${errorMessage(error)}`,
      );
    }

    return { success: true, sent: delivered.length, failed };
  }

  /**
   * The meeting's active share link, found the way meeting-service's
   * ShareLinkService.getShareLink finds it. The app creates one before it
   * asks for a link, so a missing one is a conflict, not something to make here.
   */
  private async activeShareUrl({ meetingId, organizationId }: SendRecapRequest): Promise<string> {
    const shares = meetingShareLinksReadModel;
    const [share] = await this.drizzle.db
      .select({ token: shares.token })
      .from(shares)
      .where(
        and(
          eq(shares.meetingId, meetingId),
          eq(shares.organizationId, organizationId),
          isNull(shares.revokedAt),
          gt(shares.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(shares.createdAt))
      .limit(1);

    if (!share?.token) {
      throw new ConflictException({
        code: 'RECAP_LINK_MISSING',
        message: 'This meeting has no active share link. Create one and try again.',
      });
    }
    return buildShareUrl(share.token, this.configService.get('SHARE_BASE_URL'));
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
   * Fixed windows in Redis: sends per sender per hour, then recipients per
   * sender per hour and per workspace per day. Recipient quota is only
   * charged once the send count passes. Without Redis, production refuses to
   * send rather than send unmetered; other environments carry on.
   */
  private async consumeRateLimit(
    userId: string,
    organizationId: string,
    recipients: number,
  ): Promise<void> {
    const production = this.configService.isProduction;
    if (!this.redis.isAvailable()) {
      if (production) throw this.limiterUnavailable();
      return;
    }

    const userKey = hashIdentifier(userId);
    const orgKey = hashIdentifier(organizationId);
    try {
      const sends = await this.redis.consumeFixedWindow(
        `meeting-recap:sends:${userKey}`,
        RECAP_SENDS_PER_HOUR,
        HOUR_SECONDS,
      );
      if (!sends.allowed) throw this.rateLimited([sends.retryAfterSeconds]);

      const quotas = await Promise.all([
        this.redis.consumeFixedWindow(
          `meeting-recap:recipients:${userKey}`,
          RECAP_RECIPIENTS_PER_HOUR,
          HOUR_SECONDS,
          recipients,
        ),
        this.redis.consumeFixedWindow(
          `meeting-recap:org-recipients:${orgKey}`,
          RECAP_ORG_RECIPIENTS_PER_DAY,
          DAY_SECONDS,
          recipients,
        ),
      ]);
      const denied = quotas.filter((limit) => !limit.allowed);
      if (denied.length > 0) throw this.rateLimited(denied.map((limit) => limit.retryAfterSeconds));
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Recap email limiter failed code=RATE_LIMIT_UNAVAILABLE');
      if (production) throw this.limiterUnavailable();
    }
  }

  private rateLimited(retryAfter: number[]) {
    return new HttpException(
      {
        code: 'RECAP_EMAIL_RATE_LIMITED',
        message: 'You have sent a lot of recap emails. Try again later.',
        // The exception filter passes `details` through for 4xx responses.
        details: { retryAfterSeconds: Math.max(...retryAfter) },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private limiterUnavailable() {
    return new ServiceUnavailableException({
      code: 'RATE_LIMIT_UNAVAILABLE',
      message: 'Recap emails are unavailable right now.',
    });
  }
}
