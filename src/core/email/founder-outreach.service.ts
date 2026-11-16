import { Injectable } from '@nestjs/common';
import { and, eq, gte } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  behaviorEvents,
  flowDailyStats,
  homeChatMessages,
  meetingParticipants,
  meetings,
  obveeUsageEvents,
  users,
} from '@/database/schema';
import { NotificationPreferencesService } from '@/product/inbox/notification-preferences.service';
import type { EmailSendEventData } from './email-sender.worker';
import { formatEmailFromHeader } from './email-from';

const FOLLOW_UP_INACTIVITY_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export type FounderNoteResult =
  | { email: EmailSendEventData }
  | { skipped: 'user_not_found' | 'prefs_off' | 'active' };

/**
 * Personal notes from the founder to new users: a welcome shortly after
 * signup, then one follow-up if they stopped using Collabute.
 * The founder-outreach Inngest workflow decides when each one goes out.
 */
@Injectable()
export class FounderOutreachService {
  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly preferences: NotificationPreferencesService,
  ) {}

  async buildWelcome(userId: string): Promise<FounderNoteResult> {
    const recipient = await this.findRecipient(userId);
    if (!recipient) return { skipped: 'user_not_found' };
    if ((await this.preferences.getDeliveryMode(userId, 'PRODUCT_TIPS')) === 'OFF') {
      return { skipped: 'prefs_off' };
    }

    const name = this.founderName();
    return {
      email: this.note(userId, 'welcome', 'Checking in from Collabute', [
        `Hi ${recipient.firstName},`,
        'Hope your week is going well.',
        `My name is ${name}, I'm the founder of Collabute.`,
        'I saw you signed up just now and wanted to say hi. What made you try Collabute, and what do you think so far?',
        `Best,\n${name}\nFounder @ Collabute`,
      ]),
    };
  }

  async buildFollowUp(userId: string): Promise<FounderNoteResult> {
    const recipient = await this.findRecipient(userId);
    if (!recipient) return { skipped: 'user_not_found' };
    if ((await this.preferences.getDeliveryMode(userId, 'PRODUCT_TIPS')) === 'OFF') {
      return { skipped: 'prefs_off' };
    }
    if (await this.usedSince(userId, new Date(Date.now() - FOLLOW_UP_INACTIVITY_WINDOW_MS))) {
      return { skipped: 'active' };
    }

    const name = this.founderName();
    return {
      email: this.note(userId, 'follow-up', 'Anything I can help with?', [
        `Hi ${recipient.firstName},`,
        `${name} again from Collabute. I noticed you haven't been back in the app for a couple of days, so I wanted to check in.`,
        "Did something get in the way? Even a one-line reply on what was confusing, broken, or missing helps me a lot, and if it's something we can fix, I'll fix it.",
        `Best,\n${name}\nFounder @ Collabute`,
      ]),
    };
  }

  private note(
    userId: string,
    step: 'welcome' | 'follow-up',
    subject: string,
    paragraphs: string[],
  ): EmailSendEventData {
    return {
      kind: 'transactional',
      transactionalKind: 'FOUNDER_NOTE',
      dedupeKey: `founder-${step}:${userId}`,
      userId,
      category: 'PRODUCT_TIPS',
      from: formatEmailFromHeader(
        this.configService.get('FOUNDER_EMAIL_ADDRESS'),
        this.founderName(),
      ),
      replyTo: this.configService.get('FOUNDER_EMAIL_REPLY_TO'),
      title: subject,
      description: paragraphs.join('\n\n'),
    };
  }

  private founderName(): string {
    return this.configService.get('FOUNDER_EMAIL_NAME');
  }

  private async findRecipient(userId: string): Promise<{ firstName: string } | null> {
    const [row] = await this.drizzle.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!row) return null;
    return { firstName: row.name?.trim().split(/\s+/)[0] || 'there' };
  }

  private async usedSince(userId: string, since: Date): Promise<boolean> {
    const db = this.drizzle.db;
    const signals = await Promise.all([
      db
        .select({ userId: flowDailyStats.userId })
        .from(flowDailyStats)
        .where(and(eq(flowDailyStats.userId, userId), gte(flowDailyStats.updatedAt, since)))
        .limit(1),
      db
        .select({ id: meetings.id })
        .from(meetings)
        .where(and(eq(meetings.createdBy, userId), gte(meetings.createdAt, since)))
        .limit(1),
      db
        .select({ id: meetingParticipants.id })
        .from(meetingParticipants)
        .innerJoin(meetings, eq(meetingParticipants.meetingId, meetings.id))
        .where(and(eq(meetingParticipants.matchedUserId, userId), gte(meetings.actualStart, since)))
        .limit(1),
      db
        .select({ id: behaviorEvents.id })
        .from(behaviorEvents)
        .where(and(eq(behaviorEvents.userId, userId), gte(behaviorEvents.occurredAt, since)))
        .limit(1),
      db
        .select({ id: homeChatMessages.id })
        .from(homeChatMessages)
        .where(and(eq(homeChatMessages.userId, userId), gte(homeChatMessages.createdAt, since)))
        .limit(1),
      db
        .select({ id: obveeUsageEvents.id })
        .from(obveeUsageEvents)
        .where(and(eq(obveeUsageEvents.userId, userId), gte(obveeUsageEvents.createdAt, since)))
        .limit(1),
    ]);
    return signals.some((rows) => rows.length > 0);
  }
}
