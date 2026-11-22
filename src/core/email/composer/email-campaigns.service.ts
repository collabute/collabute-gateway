import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  emailCampaignRecipients,
  emailCampaigns,
  emailMessages,
  type EmailAudienceDefinition,
  type EmailCampaignRow,
  type EmailContentFormat,
} from '@/database/schema';
import { platformAdminEmails } from '@/product/platform-admin/platform-admin.constants';
import { AudienceService, firstNameOf } from './audience.service';
import { compileEmail, GMAIL_CLIP_BYTES } from './compile-email';
import { ComposerSender, DEFAULT_REPLY_TO, sesTagValue } from './composer-sender';
import { EmailTemplatesService } from './email-templates.service';
import { sampleMergeValues, unknownMergeTags, applyMergeTags } from './merge-tags';

export const CAMPAIGN_STATUSES = ['draft', 'queued', 'sending', 'paused', 'sent', 'cancelled', 'failed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export interface CampaignPatch {
  name?: string;
  subject?: string;
  preheader?: string | null;
  format?: EmailContentFormat;
  mjml?: string | null;
  html?: string | null;
  fromName?: string;
  replyTo?: string;
  audience?: EmailAudienceDefinition;
}

export interface EmailStats {
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
}

const EMPTY_STATS: EmailStats = { sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0 };
const RECIPIENT_INSERT_CHUNK = 500;

export function campaignTagFor(name: string, now = new Date()): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'campaign';
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  return sesTagValue(`${slug}-${day}-${randomBytes(2).toString('hex')}`);
}

export function contentHashOf(campaign: Pick<EmailCampaignRow, 'subject' | 'preheader' | 'html' | 'text' | 'audience' | 'replyTo' | 'fromName'>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        campaign.subject,
        campaign.preheader,
        campaign.html,
        campaign.text,
        campaign.audience,
        campaign.replyTo,
        campaign.fromName,
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}

/** What must be fixed before an email can go out. Pure, for tests. */
export async function sendProblems(content: {
  subject: string;
  html: string;
  text: string;
  mjml?: string | null;
  format: EmailContentFormat;
}): Promise<string[]> {
  const problems: string[] = [];
  if (!content.subject.trim()) problems.push('Add a subject.');
  if (!content.html.trim()) problems.push('The email has no content.');
  if (content.format === 'mjml') problems.push(...(await compileEmail('mjml', { mjml: content.mjml })).errors);
  const unknown = unknownMergeTags(content.subject, content.html, content.text);
  if (unknown.length) problems.push(`Unknown merge tags: ${unknown.map((tag) => `{{${tag}}}`).join(', ')}.`);
  if (Buffer.byteLength(content.html, 'utf8') > GMAIL_CLIP_BYTES) {
    problems.push('The HTML is over 102 KB, so Gmail will clip it.');
  }
  return problems;
}

export function isAllowedTestRecipient(email: string, extra: string | undefined): boolean {
  const allowed = new Set([
    ...platformAdminEmails(),
    ...(extra ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  ]);
  return allowed.has(email.trim().toLowerCase());
}

@Injectable()
export class EmailCampaignsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly templates: EmailTemplatesService,
    private readonly audience: AudienceService,
    private readonly sender: ComposerSender,
    private readonly configService: ConfigService,
  ) {}

  async list() {
    const rows = await this.drizzle.db.select().from(emailCampaigns).orderBy(desc(emailCampaigns.updatedAt));
    const [counts, stats] = await Promise.all([this.counts(rows.map((row) => row.id)), this.stats(rows.map((row) => row.campaignTag))]);
    return { items: rows.map((row) => this.summary(row, counts.get(row.id), stats.get(row.campaignTag))) };
  }

  async get(id: string) {
    const row = await this.find(id);
    const [counts, stats] = await Promise.all([this.counts([row.id]), this.stats([row.campaignTag])]);
    return this.detail(row, counts.get(row.id), stats.get(row.campaignTag));
  }

  async create(input: { name: string; templateId?: string | null }) {
    const name = input.name?.trim();
    if (!name) throw new BadRequestException('A draft needs a name.');
    const template = input.templateId ? await this.templates.get(input.templateId) : null;
    const [row] = await this.drizzle.db
      .insert(emailCampaigns)
      .values({
        name,
        templateId: template?.id ?? null,
        format: template?.format ?? 'mjml',
        subject: template?.subject ?? '',
        preheader: template?.preheader ?? null,
        mjml: template?.mjml ?? null,
        html: template?.html ?? '',
        text: template?.text ?? '',
        campaignTag: campaignTagFor(name),
        replyTo: DEFAULT_REPLY_TO,
      })
      .returning();
    return this.get(row.id);
  }

  async update(id: string, patch: CampaignPatch) {
    const row = await this.findDraft(id);
    const format = patch.format ?? row.format;
    const contentChanged =
      patch.format !== undefined || patch.mjml !== undefined || patch.html !== undefined || patch.preheader !== undefined;
    const source = {
      mjml: patch.mjml !== undefined ? patch.mjml : row.mjml,
      html: patch.html !== undefined ? patch.html : row.html,
      preheader: patch.preheader !== undefined ? patch.preheader : row.preheader,
    };
    const compiled = contentChanged ? await compileEmail(format, source) : null;
    await this.drizzle.db
      .update(emailCampaigns)
      .set({
        ...(patch.name !== undefined ? { name: patch.name.trim() || row.name } : {}),
        ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
        ...(patch.preheader !== undefined ? { preheader: patch.preheader } : {}),
        ...(patch.fromName !== undefined ? { fromName: patch.fromName.trim() || 'Collabute' } : {}),
        ...(patch.replyTo !== undefined ? { replyTo: patch.replyTo.trim() || DEFAULT_REPLY_TO } : {}),
        ...(patch.audience !== undefined ? { audience: patch.audience } : {}),
        ...(compiled
          ? { format, mjml: format === 'mjml' ? source.mjml : null, html: compiled.html, text: compiled.text }
          : {}),
      })
      .where(eq(emailCampaigns.id, row.id));
    return this.get(row.id);
  }

  async duplicate(id: string) {
    const row = await this.find(id);
    const name = `${row.name} (copy)`;
    const [copy] = await this.drizzle.db
      .insert(emailCampaigns)
      .values({
        name,
        templateId: row.templateId,
        format: row.format,
        subject: row.subject,
        preheader: row.preheader,
        mjml: row.mjml,
        html: row.html,
        text: row.text,
        fromName: row.fromName,
        replyTo: row.replyTo,
        audience: row.audience,
        campaignTag: campaignTagFor(name),
      })
      .returning();
    return this.get(copy.id);
  }

  async remove(id: string) {
    const row = await this.findDraft(id);
    await this.drizzle.db.delete(emailCampaigns).where(eq(emailCampaigns.id, row.id));
    return { ok: true as const };
  }

  async audiencePreview(id: string) {
    const row = await this.find(id);
    const resolved = await this.audience.resolve(row.audience);
    const first = resolved.recipients[0];
    const preview = first
      ? await this.sender.render(this.content(row), { userId: first.userId, email: first.email, firstName: first.firstName })
      : {
          subject: applyMergeTags(row.subject, sampleMergeValues(), 'text'),
          html: applyMergeTags(row.html, sampleMergeValues(), 'html'),
          text: applyMergeTags(row.text, sampleMergeValues(), 'text'),
        };
    return {
      recipients: resolved.recipients.length,
      matched: resolved.matched,
      excluded: resolved.excluded,
      suppressionListChecked: resolved.suppressionListChecked,
      contentHash: contentHashOf(row),
      subject: row.subject,
      problems: await sendProblems(row),
      sample: resolved.recipients.slice(0, 5).map((recipient) => ({ firstName: recipient.firstName })),
      preview: { subject: preview.subject, html: preview.html, text: preview.text },
    };
  }

  async sendTest(id: string, admin: { id: string; email: string; name: string | null }, to?: string) {
    const row = await this.find(id);
    const address = (to?.trim() || admin.email).toLowerCase();
    if (!isAllowedTestRecipient(address, this.configService.get('EMAIL_TEST_RECIPIENTS'))) {
      throw new ForbiddenException('Test emails can only go to Behrooz.');
    }
    await this.assertSendable(row);
    await this.sender.send(
      this.content(row),
      { userId: admin.id, email: address, firstName: firstNameOf(admin.name) },
      { kind: 'marketing', template: 'composer-test', tags: { composer_test: row.campaignTag }, test: true },
    );
    await this.drizzle.db.update(emailCampaigns).set({ testSentAt: new Date() }).where(eq(emailCampaigns.id, row.id));
    return { sent: true as const, to: address };
  }

  async send(id: string, confirm: { contentHash: string; recipients: number; subject: string }) {
    const row = await this.findDraft(id);
    await this.assertSendable(row);
    const resolved = await this.audience.resolve(row.audience);
    if (confirm.contentHash !== contentHashOf(row) || confirm.subject !== row.subject) {
      throw new ConflictException('The email changed since you reviewed it. Review it again before sending.');
    }
    if (confirm.recipients !== resolved.recipients.length) {
      throw new ConflictException(
        `The audience is now ${resolved.recipients.length} people, not ${confirm.recipients}. Review it again before sending.`,
      );
    }
    if (resolved.recipients.length === 0) throw new BadRequestException('Nobody to send to.');

    await this.drizzle.db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(emailCampaigns)
        .set({ status: 'queued', queuedAt: new Date(), contentHash: confirm.contentHash, totalCount: resolved.recipients.length })
        .where(and(eq(emailCampaigns.id, row.id), eq(emailCampaigns.status, 'draft')))
        .returning({ id: emailCampaigns.id });
      if (!claimed) throw new ConflictException('This campaign was already sent.');
      for (let index = 0; index < resolved.recipients.length; index += RECIPIENT_INSERT_CHUNK) {
        await tx
          .insert(emailCampaignRecipients)
          .values(
            resolved.recipients.slice(index, index + RECIPIENT_INSERT_CHUNK).map((recipient) => ({
              campaignId: row.id,
              userId: recipient.userId,
              email: recipient.email,
              firstName: recipient.firstName,
            })),
          )
          .onConflictDoNothing();
      }
    });
    return this.get(row.id);
  }

  async setStatus(id: string, action: 'pause' | 'resume' | 'cancel') {
    const row = await this.find(id);
    const transitions: Record<typeof action, { from: CampaignStatus[]; to: CampaignStatus }> = {
      pause: { from: ['queued', 'sending'], to: 'paused' },
      resume: { from: ['paused'], to: 'queued' },
      cancel: { from: ['queued', 'sending', 'paused'], to: 'cancelled' },
    };
    const transition = transitions[action];
    if (!transition.from.includes(row.status as CampaignStatus)) {
      throw new ConflictException(`A ${row.status} campaign can't be ${action === 'cancel' ? 'cancelled' : `${action}d`}.`);
    }
    const updated = await this.drizzle.db
      .update(emailCampaigns)
      .set({ status: transition.to, ...(action === 'cancel' ? { completedAt: new Date() } : {}) })
      .where(and(eq(emailCampaigns.id, row.id), inArray(emailCampaigns.status, transition.from)))
      .returning({ id: emailCampaigns.id });
    if (updated.length === 0) throw new ConflictException('The campaign changed while you were looking. Refresh and try again.');
    if (action === 'cancel') {
      await this.drizzle.db
        .update(emailCampaignRecipients)
        .set({ status: 'skipped', lastError: 'Campaign cancelled' })
        .where(and(eq(emailCampaignRecipients.campaignId, row.id), eq(emailCampaignRecipients.status, 'pending')));
    }
    return this.get(row.id);
  }

  content(row: EmailCampaignRow) {
    return { format: row.format, subject: row.subject, html: row.html, text: row.text, fromName: row.fromName, replyTo: row.replyTo };
  }

  private async assertSendable(row: EmailCampaignRow) {
    if (!this.sender.isConfigured()) throw new BadRequestException('Email sending is not configured on this gateway.');
    const problems = await sendProblems(row);
    if (problems.length) throw new BadRequestException(problems.join(' '));
  }

  private async counts(ids: string[]) {
    const result = new Map<string, Record<string, number>>();
    if (ids.length === 0) return result;
    const rows = await this.drizzle.db
      .select({ campaignId: emailCampaignRecipients.campaignId, status: emailCampaignRecipients.status, count: sql<number>`count(*)::int` })
      .from(emailCampaignRecipients)
      .where(inArray(emailCampaignRecipients.campaignId, ids))
      .groupBy(emailCampaignRecipients.campaignId, emailCampaignRecipients.status);
    for (const row of rows) {
      const entry = result.get(row.campaignId) ?? {};
      entry[row.status] = row.count;
      result.set(row.campaignId, entry);
    }
    return result;
  }

  async stats(tags: string[], tagName: 'campaign' | 'automation' = 'campaign'): Promise<Map<string, EmailStats>> {
    const result = new Map<string, EmailStats>();
    if (tags.length === 0) return result;
    const tag = sql<string>`${emailMessages.tags} ->> ${sql.raw(`'${tagName}'`)}`;
    const rows = await this.drizzle.db
      .select({
        tag,
        sent: sql<number>`count(*)::int`,
        delivered: sql<number>`count(${emailMessages.deliveredAt})::int`,
        opened: sql<number>`count(${emailMessages.firstOpenedAt})::int`,
        clicked: sql<number>`count(${emailMessages.firstClickedAt})::int`,
        bounced: sql<number>`count(${emailMessages.bouncedAt})::int`,
        complained: sql<number>`count(${emailMessages.complainedAt})::int`,
      })
      .from(emailMessages)
      .where(inArray(tag, tags))
      .groupBy(tag);
    for (const row of rows) result.set(row.tag, { sent: row.sent, delivered: row.delivered, opened: row.opened, clicked: row.clicked, bounced: row.bounced, complained: row.complained });
    return result;
  }

  private summary(row: EmailCampaignRow, counts: Record<string, number> = {}, stats: EmailStats = EMPTY_STATS) {
    return {
      id: row.id,
      name: row.name,
      subject: row.subject,
      status: row.status as CampaignStatus,
      audience: row.audience,
      campaignTag: row.campaignTag,
      counts: {
        total: row.totalCount,
        sent: counts.sent ?? 0,
        failed: counts.failed ?? 0,
        skipped: counts.skipped ?? 0,
        pending: (counts.pending ?? 0) + (counts.sending ?? 0),
      },
      stats,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      testSentAt: row.testSentAt?.toISOString() ?? null,
    };
  }

  private detail(row: EmailCampaignRow, counts?: Record<string, number>, stats?: EmailStats) {
    return {
      ...this.summary(row, counts, stats),
      format: row.format,
      preheader: row.preheader,
      mjml: row.mjml,
      html: row.html,
      text: row.text,
      fromName: row.fromName,
      replyTo: row.replyTo,
      templateId: row.templateId,
    };
  }

  private async find(id: string): Promise<EmailCampaignRow> {
    const [row] = await this.drizzle.db.select().from(emailCampaigns).where(eq(emailCampaigns.id, id)).limit(1);
    if (!row) throw new NotFoundException('Campaign not found.');
    return row;
  }

  private async findDraft(id: string): Promise<EmailCampaignRow> {
    const row = await this.find(id);
    if (row.status !== 'draft') throw new ConflictException('Only drafts can be changed.');
    return row;
  }
}
