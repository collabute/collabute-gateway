import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import { DrizzleService } from '@/database/drizzle.service';
import { switchRequests, user, userBilling } from '@/database/schema';
import type { FreeMonthPlan } from '@/commerce/billing/free-month';
import { PersonalBillingService } from '@/commerce/billing/personal-billing.service';
import {
  SWITCH_PRO_DAYS,
  SWITCH_REQUEST_LIMIT,
  type CreateSwitchRequestInput,
  type SwitchRequestsOverview,
} from './switch-requests';

const NOTIFY_EMAIL = 'team@collabute.com';

/**
 * collabute.ai/switch: someone who pays for another voice app asks for 30 days
 * of Pro. We email them for a receipt, then approve by hand in /admin. Approval
 * gives the account with that email a Pro comp; it goes back to Free after.
 */
@Injectable()
export class SwitchRequestsService {
  private readonly logger = new Logger(SwitchRequestsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly mailer: MailerService,
    private readonly configService: ConfigService,
    private readonly personalBilling: PersonalBillingService,
  ) {}

  async create(input: CreateSwitchRequestInput): Promise<void> {
    if (input.website.trim().length > 0) return;
    if (!this.mailer.isConfigured()) {
      throw new ServiceUnavailableException('Requests are paused for a moment. Please try again shortly.');
    }

    const email = input.email.trim().toLowerCase();
    const [approved] = await this.drizzle.db
      .select({ total: count() })
      .from(switchRequests)
      .where(eq(switchRequests.status, 'approved'));
    if ((approved?.total ?? 0) >= SWITCH_REQUEST_LIMIT) {
      throw new ConflictException('All 30-day passes have been given out. Flow dictation is still free.');
    }
    const [existing] = await this.drizzle.db
      .select({ id: switchRequests.id })
      .from(switchRequests)
      .where(and(eq(switchRequests.email, email), inArray(switchRequests.status, ['pending', 'approved'])))
      .limit(1);
    if (existing) return;

    const row = {
      name: input.name.trim(),
      email,
      app: input.app,
      plan: input.plan.trim(),
      note: input.note?.trim() || null,
    };
    await this.drizzle.db.insert(switchRequests).values(row);

    await this.send({
      to: NOTIFY_EMAIL,
      replyTo: email,
      subject: `[Collabute] Switch request - ${row.name} (${row.app})`,
      text: [
        'Switch request from collabute.ai/switch',
        '',
        `Name: ${row.name}`,
        `Email: ${email}`,
        `Pays for: ${row.app}, ${row.plan}`,
        '',
        'What they use it for:',
        row.note ?? '-',
        '',
        'Reply to ask for a screenshot of their latest receipt, then approve it in /admin.',
      ].join('\n'),
    });
    // No automatic reply to the address on the form: anyone could type someone
    // else's. The team replies by hand from team@ to ask for the receipt.
  }

  async overview(): Promise<SwitchRequestsOverview> {
    const rows = await this.drizzle.db
      .select({
        request: switchRequests,
        accountId: user.id,
      })
      .from(switchRequests)
      .leftJoin(user, sql`lower(${user.email}) = ${switchRequests.email}`)
      .orderBy(desc(switchRequests.createdAt))
      .limit(200);

    return {
      limit: SWITCH_REQUEST_LIMIT,
      approved: rows.filter((row) => row.request.status === 'approved').length,
      requests: rows.map(({ request, accountId }) => ({
        id: request.id,
        name: request.name,
        email: request.email,
        app: request.app,
        plan: request.plan,
        note: request.note,
        status: request.status,
        hasAccount: accountId !== null,
        compUntil: request.compUntil?.toISOString() ?? null,
        decidedAt: request.decidedAt?.toISOString() ?? null,
        createdAt: request.createdAt.toISOString(),
      })),
    };
  }

  async decide(id: string, decision: 'approved' | 'rejected'): Promise<{ status: string; compUntil: string | null }> {
    const [request] = await this.drizzle.db.select().from(switchRequests).where(eq(switchRequests.id, id)).limit(1);
    if (!request) throw new NotFoundException('Request not found.');
    if (request.status !== 'pending') throw new ConflictException(`This request is already ${request.status}.`);

    if (decision === 'rejected') {
      await this.drizzle.db
        .update(switchRequests)
        .set({ status: 'rejected', decidedAt: new Date() })
        .where(eq(switchRequests.id, id));
      return { status: 'rejected', compUntil: null };
    }

    const [account] = await this.drizzle.db
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${request.email}`)
      .limit(1);
    if (!account) {
      throw new BadRequestException(`No Collabute account uses ${request.email} yet. Ask them to sign up first.`);
    }

    const [billing] = await this.drizzle.db
      .select({
        currentTier: userBilling.currentTier,
        compTier: userBilling.compTier,
        stripePriceId: userBilling.stripePriceId,
      })
      .from(userBilling)
      .where(eq(userBilling.userId, account.id))
      .limit(1);
    const hadPro = (tier: string | null | undefined) => tier === 'pro' || tier === 'ultra';
    if (
      billing &&
      (hadPro(billing.currentTier) ||
        hadPro(billing.compTier) ||
        hadPro(this.personalBilling.tierForPriceId(billing.stripePriceId)))
    ) {
      throw new ConflictException('This account has had Pro or Ultra before, so the offer does not apply.');
    }

    // Claim a slot under a lock, so two approvals at once can't go over the limit.
    const claimed = await this.drizzle.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('switch-requests:approve'))`);
      const [{ approved }] = await tx
        .select({ approved: count() })
        .from(switchRequests)
        .where(eq(switchRequests.status, 'approved'));
      if (approved >= SWITCH_REQUEST_LIMIT) return false;
      const rows = await tx
        .update(switchRequests)
        .set({ status: 'approved', userId: account.id, decidedAt: new Date() })
        .where(and(eq(switchRequests.id, id), eq(switchRequests.status, 'pending')))
        .returning({ id: switchRequests.id });
      return rows.length > 0;
    });
    if (!claimed) {
      throw new ConflictException(`All ${SWITCH_REQUEST_LIMIT} passes are given out, or this request was already decided.`);
    }

    let plan: FreeMonthPlan;
    try {
      plan = await this.personalBilling.grantFreeMonth(account.id, {
        reason: 'Collabute switch offer: 30 days of Pro',
        idempotencyKey: `switch-${id}`,
        days: SWITCH_PRO_DAYS,
      });
    } catch (error) {
      // Nothing was granted, so the request goes back to pending.
      await this.drizzle.db
        .update(switchRequests)
        .set({ status: 'pending', userId: null, decidedAt: null })
        .where(eq(switchRequests.id, id));
      throw error;
    }

    // The grant landed: from here on, failures are logged, never undone.
    const compUntil = plan.kind === 'comp' ? plan.compUntil : null;
    await this.drizzle.db
      .update(switchRequests)
      .set({ compUntil })
      .where(eq(switchRequests.id, id))
      .catch((error: unknown) => this.logger.error(`Switch ${id} compUntil not saved: ${String(error)}`));

    await this.send({
      to: request.email,
      replyTo: NOTIFY_EMAIL,
      subject: 'Collabute Pro is on',
      text: [
        `Hi ${request.name.split(/\s+/)[0]},`,
        '',
        `Your ${SWITCH_PRO_DAYS} days of Pro have started: 100 meetings transcribed with no bot, 100 minutes of Obvee and unlimited Flow. Restart the Collabute app if it was open.`,
        '',
        'After that your account goes back to Free, with unlimited Flow dictation. Nothing is charged.',
        '',
        'Behrooz, Collabute',
      ].join('\n'),
    });
    return { status: 'approved', compUntil: compUntil?.toISOString() ?? null };
  }

  private async send(input: { to: string; replyTo: string; subject: string; text: string }): Promise<void> {
    try {
      await this.mailer.send({
        from: formatEmailFromHeader(
          this.configService.get('EMAIL_FROM_ADDRESS'),
          this.configService.get('EMAIL_FROM_NAME'),
        ),
        ...input,
      });
    } catch (error) {
      this.logger.error(`Switch email "${input.subject}" failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }
}
