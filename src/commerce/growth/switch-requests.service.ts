import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ReactElement } from 'react';
import { ConfigService } from '@/core/config/config.service';
import { formatEmailFromHeader } from '@/core/email/email-from';
import { MailerService } from '@/core/email/mailer.service';
import {
  SwitchRequestEmail,
  switchRequestSubject,
  type SwitchEmailKind,
} from '@/core/email/templates/switch-request';
import { FileStorageService } from '@/core/storage/file-storage.service';
import { DrizzleService } from '@/database/drizzle.service';
import { switchRequests, user, userBilling } from '@/database/schema';
import type { FreeMonthPlan } from '@/commerce/billing/free-month';
import { PersonalBillingService } from '@/commerce/billing/personal-billing.service';
import {
  SWITCH_PRO_DAYS,
  SWITCH_REQUEST_LIMIT,
  type CheckedReceipt,
  type CreateSwitchRequestInput,
  type SwitchRequestsOverview,
} from './switch-requests';

const NOTIFY_EMAIL = 'team@collabute.com';

/** A plain first name for "Hi …", or null. The form's name is free text, so nothing else from it goes out. */
export function switchFirstName(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return /^[\p{L}][\p{L}'-]{0,39}$/u.test(first) ? first : null;
}

function formatBytes(size: number): string {
  return size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

/**
 * collabute.ai/switch: someone who pays for another voice app asks for 30 days
 * of Pro and uploads their receipt. We email them that we have it, check the
 * receipt by hand in /admin, and approval gives the account with that email a
 * Pro comp; it goes back to Free after.
 */
@Injectable()
export class SwitchRequestsService {
  private readonly logger = new Logger(SwitchRequestsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly mailer: MailerService,
    private readonly configService: ConfigService,
    private readonly personalBilling: PersonalBillingService,
    private readonly storage: FileStorageService,
  ) {}

  async create(input: CreateSwitchRequestInput, receipt: CheckedReceipt | null = null): Promise<void> {
    if (input.website.trim().length > 0) return;
    if (!this.mailer.isConfigured()) {
      throw new ServiceUnavailableException('Requests are paused for a moment. Please try again shortly.');
    }
    if (receipt && !this.storage.isDocumentStorageEnabled()) {
      throw new ServiceUnavailableException('Receipt uploads are paused for a moment. Please try again shortly.');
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
    // One request per email, and no second confirmation email for it.
    if (existing) return;

    const row = {
      name: input.name.trim(),
      email,
      app: input.app,
      plan: input.plan.trim(),
      note: input.note?.trim() || null,
    };
    const [created] = await this.drizzle.db.insert(switchRequests).values(row).returning({ id: switchRequests.id });

    if (receipt) {
      try {
        const stored = await this.storage.uploadSwitchReceipt(created.id, receipt);
        await this.drizzle.db
          .update(switchRequests)
          .set({
            receiptStorageUrl: stored.storageUrl,
            receiptName: receipt.originalname,
            receiptMimeType: receipt.mimetype,
            receiptSize: receipt.buffer.length,
          })
          .where(eq(switchRequests.id, created.id));
      } catch (error) {
        // Without the receipt the request is no use: drop it so they can send it again.
        this.logger.error(`Switch receipt upload failed: ${error instanceof Error ? error.message : 'unknown'}`);
        await this.drizzle.db.delete(switchRequests).where(eq(switchRequests.id, created.id));
        throw new ServiceUnavailableException("We couldn't save your receipt. Please try again in a moment.");
      }
    }

    await this.send({
      to: NOTIFY_EMAIL,
      replyTo: email,
      subject: `[Collabute] Switch request - ${row.name} (${row.app})`,
      template: 'switch-request-notice',
      text: [
        'Switch request from collabute.ai/switch',
        '',
        `Name: ${row.name}`,
        `Email: ${email}`,
        `Pays for: ${row.app}, ${row.plan}`,
        `Receipt: ${receipt ? `${receipt.originalname} (${formatBytes(receipt.buffer.length)}), open it in /admin` : 'none attached, ask for it by reply'}`,
        '',
        'What they use it for:',
        row.note ?? '-',
        '',
        'Check the receipt, then approve or reject it in collabute.ai/admin (Switchers).',
      ].join('\n'),
    });
    await this.sendToRequester('received', { name: row.name, app: row.app, email, hasReceipt: Boolean(receipt) });
  }

  /** A link to the receipt that works for five minutes, for /admin. */
  async receiptUrl(id: string): Promise<{ url: string; name: string; mimeType: string }> {
    const [request] = await this.drizzle.db
      .select({
        storageUrl: switchRequests.receiptStorageUrl,
        name: switchRequests.receiptName,
        mimeType: switchRequests.receiptMimeType,
      })
      .from(switchRequests)
      .where(eq(switchRequests.id, id))
      .limit(1);
    if (!request) throw new NotFoundException('Request not found.');
    if (!request.storageUrl) throw new NotFoundException('This request has no receipt file.');
    return {
      url: await this.storage.getPresignedUrl(request.storageUrl, 300),
      name: request.name ?? 'receipt',
      mimeType: request.mimeType ?? 'application/octet-stream',
    };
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
        receipt: request.receiptStorageUrl
          ? {
              name: request.receiptName ?? 'receipt',
              mimeType: request.receiptMimeType ?? 'application/octet-stream',
              size: request.receiptSize ?? 0,
            }
          : null,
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
    const hadPro = (tier: string | null | undefined) =>
      tier === 'pro' || tier === 'enterprise' || tier === 'ultra';
    if (
      billing &&
      (hadPro(billing.currentTier) ||
        hadPro(billing.compTier) ||
        hadPro(this.personalBilling.tierForPriceId(billing.stripePriceId)))
    ) {
      throw new ConflictException('This account has had Pro before, so the offer does not apply.');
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

    await this.sendToRequester('approved', { name: request.name, app: request.app, email: request.email });
    return { status: 'approved', compUntil: compUntil?.toISOString() ?? null };
  }

  private async sendToRequester(
    kind: SwitchEmailKind,
    input: { name: string; app: string; email: string; hasReceipt?: boolean },
  ): Promise<void> {
    await this.send({
      to: input.email,
      replyTo: NOTIFY_EMAIL,
      subject: switchRequestSubject(kind, SWITCH_PRO_DAYS),
      template: `switch-request-${kind}`,
      react: SwitchRequestEmail({
        kind,
        firstName: switchFirstName(input.name),
        app: input.app,
        email: input.email,
        days: SWITCH_PRO_DAYS,
        hasReceipt: input.hasReceipt,
      }),
    });
  }

  private async send(
    input: { to: string; replyTo: string; subject: string; template: string } & (
      | { text: string }
      | { react: ReactElement }
    ),
  ): Promise<void> {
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
