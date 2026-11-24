import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  emailAutomationRuns,
  emailAutomations,
  type EmailAutomationCondition,
  type EmailAutomationRow,
  type EmailContentFormat,
} from '@/database/schema';
import {
  AUTOMATION_CONDITION_KEYS,
  AUTOMATION_CONDITIONS,
  AUTOMATION_EVENT_KEYS,
  AUTOMATION_EVENTS,
  AUTOMATION_PRESETS,
} from './automation-catalog';
import { firstNameOf } from './audience.service';
import { compileEmail } from './compile-email';
import { ComposerSender } from './composer-sender';
import { EmailCampaignsService, isAllowedTestRecipient, sendProblems, type EmailStats } from './email-campaigns.service';
import { AUTOMATION_PRESET_EMAILS } from './library/library.generated';
import { sampleMergeValues } from './merge-tags';

export interface AutomationPatch {
  name?: string;
  description?: string | null;
  triggerEvent?: string;
  delayMinutes?: number;
  conditions?: EmailAutomationCondition[];
  exitConditions?: EmailAutomationCondition[];
  frequency?: 'once' | 'every_time';
  kind?: 'marketing' | 'transactional';
  subject?: string;
  preheader?: string | null;
  format?: EmailContentFormat;
  mjml?: string | null;
  html?: string | null;
  fromName?: string;
  replyTo?: string;
}

/** Tag every automation email carries, so its stats and the Emails dashboard can find it. */
export function automationTag(row: Pick<EmailAutomationRow, 'id' | 'presetKey'>): string {
  return `auto-${row.presetKey ?? row.id}`.replace(/_/g, '-');
}

const MAX_DELAY_MINUTES = 90 * 24 * 60;

function validConditions(conditions: EmailAutomationCondition[] | undefined, label: string) {
  if (conditions === undefined) return undefined;
  for (const condition of conditions) {
    if (!(AUTOMATION_CONDITION_KEYS as string[]).includes(condition.key)) {
      throw new BadRequestException(`Unknown ${label} condition: ${condition.key}.`);
    }
  }
  return conditions.map((condition) => ({ key: condition.key, negate: Boolean(condition.negate) }));
}

@Injectable()
export class EmailAutomationsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly sender: ComposerSender,
    private readonly campaigns: EmailCampaignsService,
    private readonly configService: ConfigService,
  ) {}

  private presetsRefreshed = false;

  /** Creates missing presets, and refreshes presets nobody has edited or switched on, so preset fixes reach them. */
  async ensurePresets(): Promise<void> {
    const values = await Promise.all(AUTOMATION_PRESETS.map(async (preset) => {
      const email = AUTOMATION_PRESET_EMAILS[preset.key];
      const compiled = await compileEmail('mjml', { mjml: email.mjml, preheader: email.preheader });
      return {
        presetKey: preset.key,
        name: preset.name,
        description: preset.description,
        enabled: false,
        triggerEvent: preset.triggerEvent,
        delayMinutes: preset.delayMinutes,
        conditions: preset.conditions,
        exitConditions: preset.exitConditions,
        frequency: preset.frequency,
        kind: preset.kind,
        format: 'mjml' as const,
        subject: email.subject,
        preheader: email.preheader,
        mjml: email.mjml,
        html: compiled.html,
        text: compiled.text,
      };
    }));
    await this.drizzle.db
      .insert(emailAutomations)
      .values(values)
      .onConflictDoNothing({ target: emailAutomations.presetKey, where: sql`${emailAutomations.presetKey} IS NOT NULL` });
    if (this.presetsRefreshed) return;
    for (const value of values) {
      await this.drizzle.db
        .update(emailAutomations)
        .set({ ...value, updatedAt: sql`${emailAutomations.createdAt}` })
        .where(
          and(
            eq(emailAutomations.presetKey, value.presetKey),
            eq(emailAutomations.enabled, false),
            sql`${emailAutomations.updatedAt} = ${emailAutomations.createdAt}`,
          ),
        );
    }
    this.presetsRefreshed = true;
  }

  async list() {
    await this.ensurePresets();
    const rows = await this.drizzle.db.select().from(emailAutomations).orderBy(asc(emailAutomations.createdAt));
    const order = new Map(AUTOMATION_PRESETS.map((preset, index) => [preset.key as string, index]));
    rows.sort((a, b) => (order.get(a.presetKey ?? '') ?? 999) - (order.get(b.presetKey ?? '') ?? 999));
    const [runCounts, stats] = await Promise.all([this.runCounts(rows.map((row) => row.id)), this.campaigns.stats(rows.map(automationTag), 'automation')]);
    return {
      items: rows.map((row) => this.summary(row, runCounts.get(row.id), stats.get(automationTag(row)))),
      events: AUTOMATION_EVENTS,
      conditions: AUTOMATION_CONDITIONS,
    };
  }

  async get(id: string) {
    const row = await this.find(id);
    const [runCounts, stats, waiting, recent] = await Promise.all([
      this.runCounts([row.id]),
      this.campaigns.stats([automationTag(row)], 'automation'),
      this.drizzle.db
        .select()
        .from(emailAutomationRuns)
        .where(and(eq(emailAutomationRuns.automationId, row.id), eq(emailAutomationRuns.status, 'waiting')))
        .orderBy(asc(emailAutomationRuns.sendAt))
        .limit(50),
      this.drizzle.db
        .select()
        .from(emailAutomationRuns)
        .where(and(eq(emailAutomationRuns.automationId, row.id), inArray(emailAutomationRuns.status, ['sent', 'exited', 'skipped', 'failed'])))
        .orderBy(desc(emailAutomationRuns.completedAt))
        .limit(50),
    ]);
    return {
      ...this.summary(row, runCounts.get(row.id), stats.get(automationTag(row))),
      format: row.format,
      preheader: row.preheader,
      mjml: row.mjml,
      html: row.html,
      text: row.text,
      fromName: row.fromName,
      replyTo: row.replyTo,
      waiting: waiting.map((run) => ({
        runId: run.id,
        firstName: run.firstName,
        enteredAt: run.enteredAt.toISOString(),
        sendAt: run.sendAt.toISOString(),
      })),
      recent: recent.map((run) => ({
        runId: run.id,
        firstName: run.firstName,
        status: run.status,
        at: (run.completedAt ?? run.enteredAt).toISOString(),
        reason: run.reason,
      })),
    };
  }

  async create(input: { name: string }) {
    const name = input.name?.trim();
    if (!name) throw new BadRequestException('An automation needs a name.');
    const [row] = await this.drizzle.db
      .insert(emailAutomations)
      .values({ name, triggerEvent: 'user.signed_up', enabled: false })
      .returning();
    return this.get(row.id);
  }

  async update(id: string, patch: AutomationPatch) {
    const row = await this.find(id);
    if (patch.triggerEvent !== undefined && !(AUTOMATION_EVENT_KEYS as string[]).includes(patch.triggerEvent)) {
      throw new BadRequestException('Unknown event.');
    }
    if (patch.delayMinutes !== undefined && (!Number.isInteger(patch.delayMinutes) || patch.delayMinutes < 0 || patch.delayMinutes > MAX_DELAY_MINUTES)) {
      throw new BadRequestException('The wait must be between 0 minutes and 90 days.');
    }
    const conditions = validConditions(patch.conditions, 'only if');
    const exitConditions = validConditions(patch.exitConditions, 'stop if');
    const format = patch.format ?? row.format;
    const contentChanged = patch.format !== undefined || patch.mjml !== undefined || patch.html !== undefined || patch.preheader !== undefined;
    const source = {
      mjml: patch.mjml !== undefined ? patch.mjml : row.mjml,
      html: patch.html !== undefined ? patch.html : row.html,
      preheader: patch.preheader !== undefined ? patch.preheader : row.preheader,
    };
    const compiled = contentChanged ? await compileEmail(format, source) : null;
    await this.drizzle.db
      .update(emailAutomations)
      .set({
        ...(patch.name !== undefined ? { name: patch.name.trim() || row.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.triggerEvent !== undefined ? { triggerEvent: patch.triggerEvent } : {}),
        ...(patch.delayMinutes !== undefined ? { delayMinutes: patch.delayMinutes } : {}),
        ...(conditions ? { conditions } : {}),
        ...(exitConditions ? { exitConditions } : {}),
        ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
        ...(patch.preheader !== undefined ? { preheader: patch.preheader } : {}),
        ...(patch.fromName !== undefined ? { fromName: patch.fromName.trim() || 'Collabute' } : {}),
        ...(patch.replyTo !== undefined ? { replyTo: patch.replyTo.trim() || row.replyTo } : {}),
        ...(compiled ? { format, mjml: format === 'mjml' ? source.mjml : null, html: compiled.html, text: compiled.text } : {}),
      })
      .where(eq(emailAutomations.id, row.id));
    return this.get(row.id);
  }

  async setEnabled(id: string, enabled: boolean, confirm?: boolean) {
    const row = await this.find(id);
    if (enabled) {
      if (confirm !== true) throw new BadRequestException('Confirm to turn this automation on.');
      if (!this.sender.isConfigured()) throw new BadRequestException('Email sending is not configured on this gateway.');
      const problems = await sendProblems(row);
      if (problems.length) throw new BadRequestException(problems.join(' '));
    }
    await this.drizzle.db
      .update(emailAutomations)
      .set(enabled ? { enabled: true, enabledAt: row.enabled ? row.enabledAt : new Date() } : { enabled: false })
      .where(eq(emailAutomations.id, row.id));
    return this.get(row.id);
  }

  async sendTest(id: string, admin: { id: string; email: string; name: string | null }, to?: string) {
    const row = await this.find(id);
    const address = (to?.trim() || admin.email).toLowerCase();
    if (!isAllowedTestRecipient(address, this.configService.get('EMAIL_TEST_RECIPIENTS'))) {
      throw new ForbiddenException('Test emails can only go to Behrooz.');
    }
    if (!this.sender.isConfigured()) throw new BadRequestException('Email sending is not configured on this gateway.');
    const problems = await sendProblems(row);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    const samples = sampleMergeValues();
    await this.sender.send(
      this.content(row),
      {
        userId: admin.id,
        email: address,
        firstName: firstNameOf(admin.name),
        values: {
          plan_name: samples.plan_name,
          trial_end_date: samples.trial_end_date,
          next_charge: samples.next_charge,
          inviter_name: samples.inviter_name,
          team_name: samples.team_name,
          invite_url: samples.invite_url,
          integration_name: samples.integration_name,
        },
      },
      { kind: row.kind as 'marketing' | 'transactional', template: 'composer-test', tags: { composer_test: automationTag(row) }, test: true },
    );
    return { sent: true as const, to: address };
  }

  async remove(id: string) {
    const row = await this.find(id);
    if (row.presetKey) throw new ConflictException('Presets can be switched off but not deleted.');
    await this.drizzle.db.delete(emailAutomations).where(eq(emailAutomations.id, row.id));
    return { ok: true as const };
  }

  content(row: EmailAutomationRow) {
    return { format: row.format, subject: row.subject, html: row.html, text: row.text, fromName: row.fromName, replyTo: row.replyTo };
  }

  private async runCounts(ids: string[]) {
    const result = new Map<string, Record<string, number>>();
    if (ids.length === 0) return result;
    const rows = await this.drizzle.db
      .select({ automationId: emailAutomationRuns.automationId, status: emailAutomationRuns.status, count: sql<number>`count(*)::int` })
      .from(emailAutomationRuns)
      .groupBy(emailAutomationRuns.automationId, emailAutomationRuns.status)
      .where(inArray(emailAutomationRuns.automationId, ids));
    for (const row of rows) {
      const entry = result.get(row.automationId) ?? {};
      entry[row.status] = row.count;
      result.set(row.automationId, entry);
    }
    return result;
  }

  private summary(row: EmailAutomationRow, runs: Record<string, number> = {}, stats?: EmailStats) {
    const entered = Object.values(runs).reduce((total, value) => total + value, 0);
    return {
      id: row.id,
      presetKey: row.presetKey,
      name: row.name,
      description: row.description,
      enabled: row.enabled,
      enabledAt: row.enabledAt?.toISOString() ?? null,
      triggerEvent: row.triggerEvent,
      delayMinutes: row.delayMinutes,
      conditions: row.conditions,
      exitConditions: row.exitConditions,
      frequency: row.frequency as 'once' | 'every_time',
      kind: row.kind as 'marketing' | 'transactional',
      subject: row.subject,
      stats: {
        entered,
        waiting: (runs.waiting ?? 0) + (runs.sending ?? 0),
        sent: stats?.sent ?? runs.sent ?? 0,
        delivered: stats?.delivered ?? 0,
        opened: stats?.opened ?? 0,
        clicked: stats?.clicked ?? 0,
        exited: runs.exited ?? 0,
        skipped: runs.skipped ?? 0,
      },
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async find(id: string): Promise<EmailAutomationRow> {
    const [row] = await this.drizzle.db.select().from(emailAutomations).where(eq(emailAutomations.id, id)).limit(1);
    if (!row) throw new NotFoundException('Automation not found.');
    return row;
  }
}
