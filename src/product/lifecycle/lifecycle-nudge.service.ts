import { Injectable, Logger } from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { and, desc, eq, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { EmailService } from '@/core/email/email.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  linearIdentities,
  meetingParticipants,
  meetings,
  sessions,
  users,
} from '@/database/schema';
import { NotificationPreferencesService } from '@/product/inbox/notification-preferences.service';
import type {
  LifecycleNudgeInput,
  LifecycleNudgeResult,
  LifecycleNudgeVariant,
} from './lifecycle-nudge.types';

const RETURN_WINDOW_MS = 2 * 60 * 60 * 1000;
const PRODUCT_TIPS_CATEGORY = 'PRODUCT_TIPS' as const;

interface ResolvedUser {
  id: string;
  email: string;
  createdAt: Date;
}

@Injectable()
export class LifecycleNudgeService {
  private readonly logger = new Logger(LifecycleNudgeService.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly emailService: EmailService,
    private readonly preferences: NotificationPreferencesService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  async handleNudge(input: LifecycleNudgeInput): Promise<LifecycleNudgeResult> {
    const user = await this.findUser(input);
    if (!user) {
      const hasIdentity = Boolean(input.email || input.userId || input.distinctId);
      return {
        accepted: true,
        skipped: true,
        reason: hasIdentity ? 'user_not_found' : 'missing_identity',
      };
    }

    const deliveryMode = await this.preferences.getDeliveryMode(user.id, PRODUCT_TIPS_CATEGORY);
    if (deliveryMode === 'OFF') {
      return { accepted: true, skipped: true, reason: 'prefs_off' };
    }

    if (await this.hasActivated(user.id)) {
      return { accepted: true, skipped: true, reason: 'already_activated' };
    }

    const variant = (await this.hasReturnedAfterSignup(user))
      ? 'never_recorded'
      : 'never_returned';
    const copy = this.buildCopy(variant);
    const step = input.step.trim() || 'day_2';

    await this.emailService.sendTransactional({
      userId: user.id,
      transactionalKind: 'LIFECYCLE_NUDGE',
      category: PRODUCT_TIPS_CATEGORY,
      dedupeKey: `lifecycle-nudge:${user.id}:${step}`,
      title: copy.title,
      description: copy.description,
      actionUrl: copy.actionUrl,
      metadata: { variant, step, actionLabel: copy.actionLabel },
    });

    return { accepted: true, skipped: false, userId: user.id, variant, step };
  }

  private async findUser(input: LifecycleNudgeInput): Promise<ResolvedUser | null> {
    const email = this.normalizeEmail(input.email);
    const conditions: SQL[] = [];
    if (input.userId) conditions.push(eq(users.id, input.userId));
    if (email) conditions.push(sql`lower(${users.email}) = ${email}`);
    if (input.distinctId) conditions.push(eq(users.id, input.distinctId));
    if (conditions.length === 0) return null;

    const [row] = await this.drizzle.db
      .select({ id: users.id, email: users.email, createdAt: users.createdAt })
      .from(users)
      .where(or(...conditions))
      .limit(1);

    return row ?? null;
  }

  private async hasActivated(userId: string): Promise<boolean> {
    const [createdMeeting, participated, linear] = await Promise.all([
      this.drizzle.db
        .select({ id: meetings.id })
        .from(meetings)
        .where(and(eq(meetings.createdBy, userId), isNotNull(meetings.actualStart)))
        .limit(1),
      this.drizzle.db
        .select({ id: meetingParticipants.id })
        .from(meetingParticipants)
        .innerJoin(meetings, eq(meetingParticipants.meetingId, meetings.id))
        .where(and(eq(meetingParticipants.matchedUserId, userId), isNotNull(meetings.actualStart)))
        .limit(1),
      this.drizzle.db
        .select({ id: linearIdentities.id })
        .from(linearIdentities)
        .where(eq(linearIdentities.userId, userId))
        .limit(1),
    ]);

    return createdMeeting.length > 0 || participated.length > 0 || linear.length > 0;
  }

  private async hasReturnedAfterSignup(user: ResolvedUser): Promise<boolean> {
    const sessionRows = await this.drizzle.db
      .select({ createdAt: sessions.createdAt })
      .from(sessions)
      .where(eq(sessions.userId, user.id))
      .orderBy(desc(sessions.createdAt))
      .limit(2);

    if (sessionRows.length >= 2) return true;

    const latest = sessionRows[0];
    if (latest && latest.createdAt.getTime() - user.createdAt.getTime() > RETURN_WINDOW_MS) {
      return true;
    }

    return this.hasWorkosReturn(user);
  }

  private async hasWorkosReturn(user: ResolvedUser): Promise<boolean> {
    try {
      const workosUser = await this.workos.userManagement.getUser(user.id);
      const lastSignInAt = workosUser.lastSignInAt
        ? new Date(workosUser.lastSignInAt).getTime()
        : Number.NaN;
      if (!Number.isFinite(lastSignInAt)) return false;
      return lastSignInAt - user.createdAt.getTime() > RETURN_WINDOW_MS;
    } catch (error) {
      this.logger.warn(
        `WorkOS last-sign-in lookup failed for ${user.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  private buildCopy(variant: LifecycleNudgeVariant): {
    title: string;
    description: string;
    actionUrl: string;
    actionLabel: string;
  } {
    const actionUrl =
      this.configService.get('FRONTEND_URL') ?? this.configService.get('LANDING_URL');

    if (variant === 'never_recorded') {
      return {
        title: 'Record your first meeting',
        description:
          "You're in — the next step is one recorded meeting. Collabute captures it, writes the transcript, and pulls out action items so nothing gets lost.",
        actionUrl,
        actionLabel: 'Record a meeting',
      };
    }

    return {
      title: 'Finish setting up Collabute',
      description:
        "You created an account but haven't opened Collabute since. Install the desktop app and record a meeting — we'll turn it into a transcript, tasks, and follow-ups.",
      actionUrl,
      actionLabel: 'Open Collabute',
    };
  }

  private normalizeEmail(email: string | undefined): string | undefined {
    const normalized = email?.trim().toLowerCase();
    return normalized || undefined;
  }
}
