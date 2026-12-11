import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { GetAccountCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  emailAutomationEvents,
  emailAutomationRuns,
  emailAutomations,
  emailCampaignRecipients,
  emailCampaigns,
  emailRunnerLeases,
  userBilling,
  users,
  type EmailAutomationRow,
  type EmailAutomationRunRow,
  type EmailCampaignRecipientRow,
  type EmailCampaignRow,
} from '@/database/schema';
import { normalizePersonalTier } from '@/commerce/billing/billing.types';
import { effectivePersonalTier } from '@/commerce/billing/personal-entitlement';
import { AudienceService, firstNameOf, type ExclusionLists } from './audience.service';
import { AutomationConditions, allHold, firstThatHolds } from './automation-conditions';
import { AUTOMATION_CONDITIONS } from './automation-catalog';
import { ComposerSender, type ComposedContent } from './composer-sender';
import { automationTag } from './email-automations.service';

const TICK_MS = 5_000;
const LEASE_NAME = 'email-sender';
const LEASE_SECONDS = 30;
const STALE_CLAIM_MS = 10 * 60 * 1000;
const EXIT_SWEEP_MS = 10 * 60 * 1000;
const EXCLUSIONS_CACHE_MS = 60 * 1000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60 * 1000;
const NEXT_CHARGE_TAG = /\{\{\s*next_charge\b/;
const EVENT_BATCH = 500;

const PLAN_LABELS: Record<string, string> = { free: 'Free', pro: 'Pro', enterprise: 'Enterprise' };

function isThrottle(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? '';
  return /Throttl|TooManyRequests|LimitExceeded/i.test(name);
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function formatDate(value: Date): string {
  return value.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function isExcluded(email: string, lists: ExclusionLists, marketing: boolean): string | null {
  const address = email.toLowerCase();
  if (lists.complained.has(address)) return 'Marked an earlier email as spam';
  if (lists.hardBounced.has(address)) return 'Address bounced before';
  if (lists.suppressed.has(address)) return 'On the SES suppression list';
  if (marketing && lists.productTipsOff.has(address)) return 'Turned product emails off';
  return null;
}

/**
 * The email composer's background sender. Every few seconds one gateway
 * instance (holding a short database lease) enrols new automation events,
 * sends automation emails that are due, and works through queued campaigns at
 * the bulk rate. All state lives in the database, so a restart resumes where
 * it stopped; a row claimed by a process that died is marked failed, never
 * sent twice.
 */
@Injectable()
export class EmailComposerRunner {
  private readonly logger = new Logger(EmailComposerRunner.name);
  private readonly holder = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
  private readonly ses: SESv2Client;
  private running = false;
  private lastExitSweep = 0;
  private exclusions: { expiresAt: number; lists: ExclusionLists } | null = null;
  private sesRate: { expiresAt: number; perSecond: number | null } | null = null;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly sender: ComposerSender,
    private readonly audience: AudienceService,
    private readonly conditions: AutomationConditions,
  ) {
    const region =
      configService.get('SES_REGION')?.trim() || configService.get('AWS_REGION')?.trim() || 'us-east-1';
    this.ses = new SESv2Client({ region });
  }

  @Interval('email-composer-runner', TICK_MS)
  async tick(): Promise<void> {
    if (this.running || process.env.EMAIL_RUNNER_DISABLED === '1' || process.env.NODE_ENV === 'test') return;
    if (!this.sender.isConfigured()) return;
    this.running = true;
    try {
      if (!(await this.acquireLease())) return;
      await this.failStaleClaims();
      await this.enrolEvents();
      if (Date.now() - this.lastExitSweep > EXIT_SWEEP_MS) {
        this.lastExitSweep = Date.now();
        await this.sweepExits();
      }
      const rate = await this.ratePerSecond();
      let budget = Math.max(1, Math.floor((rate * TICK_MS) / 1000));
      budget -= await this.sendDueRuns(budget, rate);
      if (budget > 0) await this.sendCampaigns(budget, rate);
    } catch (error) {
      this.logger.error(`Email runner tick failed: ${errorMessage(error)}`);
    } finally {
      this.running = false;
    }
  }

  private async acquireLease(): Promise<boolean> {
    const rows = await this.drizzle.db
      .insert(emailRunnerLeases)
      .values({ name: LEASE_NAME, holder: this.holder, expiresAt: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
      .onConflictDoUpdate({
        target: emailRunnerLeases.name,
        set: { holder: this.holder, expiresAt: sql`now() + make_interval(secs => ${LEASE_SECONDS})` },
        setWhere: sql`${emailRunnerLeases.expiresAt} < now() or ${emailRunnerLeases.holder} = ${this.holder}`,
      })
      .returning({ holder: emailRunnerLeases.holder });
    return rows[0]?.holder === this.holder;
  }

  /** Half the SES account rate, capped by EMAIL_BULK_RATE_PER_SECOND. */
  private async ratePerSecond(): Promise<number> {
    const configured = this.configService.get('EMAIL_BULK_RATE_PER_SECOND') ?? 5;
    if (!this.sesRate || this.sesRate.expiresAt < Date.now()) {
      let perSecond: number | null = null;
      try {
        const account = await this.ses.send(new GetAccountCommand({}));
        const max = account.SendQuota?.MaxSendRate;
        perSecond = max ? max / 2 : null;
      } catch {
        perSecond = null;
      }
      this.sesRate = { expiresAt: Date.now() + 60 * 60 * 1000, perSecond };
    }
    return Math.max(1, Math.min(configured, this.sesRate.perSecond ?? configured));
  }

  private async exclusionLists(): Promise<ExclusionLists> {
    if (!this.exclusions || this.exclusions.expiresAt < Date.now()) {
      this.exclusions = { expiresAt: Date.now() + EXCLUSIONS_CACHE_MS, lists: await this.audience.exclusionLists() };
    }
    return this.exclusions.lists;
  }

  private async failStaleClaims(): Promise<void> {
    const before = new Date(Date.now() - STALE_CLAIM_MS);
    const reason = 'Interrupted while sending; it may have gone out, so it was not retried.';
    await this.drizzle.db
      .update(emailCampaignRecipients)
      .set({ status: 'failed', lastError: reason })
      .where(and(eq(emailCampaignRecipients.status, 'sending'), lt(emailCampaignRecipients.claimedAt, before)));
    await this.drizzle.db
      .update(emailAutomationRuns)
      .set({ status: 'failed', reason, completedAt: new Date() })
      .where(and(eq(emailAutomationRuns.status, 'sending'), lt(emailAutomationRuns.claimedAt, before)));
  }

  /** Turns new domain events into waiting runs for every automation that is on. */
  async enrolEvents(): Promise<number> {
    const events = await this.drizzle.db
      .select()
      .from(emailAutomationEvents)
      .where(isNull(emailAutomationEvents.processedAt))
      .orderBy(asc(emailAutomationEvents.occurredAt))
      .limit(EVENT_BATCH);
    if (events.length === 0) return 0;

    const automations = await this.drizzle.db
      .select()
      .from(emailAutomations)
      .where(eq(emailAutomations.enabled, true));
    const userIds = [...new Set(events.flatMap((event) => (event.userId ? [event.userId] : [])))];
    const people = userIds.length
      ? await this.drizzle.db
          .select({ id: users.id, email: users.email, name: users.name })
          .from(users)
          .where(inArray(users.id, userIds))
      : [];
    const byId = new Map(people.map((person) => [person.id, person]));

    let enrolled = 0;
    for (const event of events) {
      const person = event.userId ? byId.get(event.userId) : undefined;
      const email = (person?.email ?? event.email ?? '').toLowerCase();
      const matching = automations.filter(
        (automation) =>
          automation.triggerEvent === event.name && automation.enabledAt && automation.enabledAt <= event.occurredAt,
      );
      if (email) {
        for (const automation of matching) {
          const sendAt = new Date(Math.max(Date.now(), event.occurredAt.getTime() + automation.delayMinutes * 60_000));
          const inserted = await this.drizzle.db
            .insert(emailAutomationRuns)
            .values({
              automationId: automation.id,
              eventId: event.id,
              userId: event.userId,
              email,
              firstName: firstNameOf(person?.name) ?? event.data.first_name ?? null,
              data: event.data,
              dedupeKey: automation.frequency === 'every_time' ? event.id : (event.userId ?? email),
              sendAt,
            })
            .onConflictDoNothing()
            .returning({ id: emailAutomationRuns.id });
          enrolled += inserted.length;
        }
      }
      await this.drizzle.db
        .update(emailAutomationEvents)
        .set({ processedAt: new Date() })
        .where(eq(emailAutomationEvents.id, event.id));
    }
    return enrolled;
  }

  /** Lets people leave an automation as soon as a "stop if" holds, so the waiting list stays true. */
  async sweepExits(): Promise<void> {
    const waiting = await this.drizzle.db
      .select({ run: emailAutomationRuns, automation: emailAutomations })
      .from(emailAutomationRuns)
      .innerJoin(emailAutomations, eq(emailAutomations.id, emailAutomationRuns.automationId))
      .where(and(eq(emailAutomationRuns.status, 'waiting'), sql`jsonb_array_length(${emailAutomations.exitConditions}) > 0`))
      .limit(500);
    for (const { run, automation } of waiting) {
      const exit = await firstThatHolds(automation.exitConditions, this.conditions.factsFor(run));
      if (exit) await this.finishRun(run.id, 'exited', `Stopped: ${this.conditionSentence(exit)}`);
    }
  }

  private conditionSentence(condition: { key: string; negate: boolean }): string {
    const def = AUTOMATION_CONDITIONS.find((item) => item.key === condition.key);
    if (!def) return condition.key;
    return condition.negate ? def.negatedSentence : def.sentence;
  }

  private async finishRun(id: string, status: 'sent' | 'exited' | 'skipped' | 'failed', reason: string | null, sesMessageId?: string) {
    await this.drizzle.db
      .update(emailAutomationRuns)
      .set({ status, reason, completedAt: new Date(), ...(sesMessageId ? { sesMessageId } : {}) })
      .where(eq(emailAutomationRuns.id, id));
  }

  /** Sends automation emails whose wait is over. Returns how many sends it used. */
  async sendDueRuns(budget: number, rate: number): Promise<number> {
    const lists = await this.exclusionLists();
    const claimed = await this.drizzle.db.execute<{ id: string }>(sql`
      update ${emailAutomationRuns} set status = 'sending', claimed_at = now(), attempts = attempts + 1
      where id in (
        select r.id from ${emailAutomationRuns} r
        join ${emailAutomations} a on a.id = r.automation_id
        where r.status = 'waiting' and a.enabled and r.send_at <= now()
        order by r.send_at
        limit ${budget}
        for update of r skip locked
      )
      returning id`);
    const ids = claimed.rows.map((row) => row.id);
    if (ids.length === 0) return 0;

    const rows = await this.drizzle.db
      .select({ run: emailAutomationRuns, automation: emailAutomations })
      .from(emailAutomationRuns)
      .innerJoin(emailAutomations, eq(emailAutomations.id, emailAutomationRuns.automationId))
      .where(inArray(emailAutomationRuns.id, ids));
    let used = 0;
    for (const { run, automation } of rows) {
      const outcome = await this.processRun(run, automation, lists);
      if (outcome === 'sent' || outcome === 'failed') {
        used += 1;
        await sleep(1000 / rate);
      }
    }
    return used;
  }

  private async processRun(
    run: EmailAutomationRunRow,
    automation: EmailAutomationRow,
    lists: ExclusionLists,
  ): Promise<'sent' | 'exited' | 'skipped' | 'failed' | 'retry'> {
    const marketing = automation.kind === 'marketing';
    const excluded = isExcluded(run.email, lists, marketing);
    if (excluded) {
      await this.finishRun(run.id, 'skipped', excluded);
      return 'skipped';
    }
    let values: Record<string, string>;
    try {
      const facts = this.conditions.factsFor(run);
      const exit = await firstThatHolds(automation.exitConditions, facts);
      if (exit) {
        await this.finishRun(run.id, 'exited', `Stopped: ${this.conditionSentence(exit)}`);
        return 'exited';
      }
      for (const condition of automation.conditions) {
        if (!(await allHold([condition], facts))) {
          await this.finishRun(run.id, 'skipped', `Not sent: ${this.conditionSentence({ ...condition, negate: !condition.negate })}`);
          return 'skipped';
        }
      }
      values = await this.runValues(run);
      if (NEXT_CHARGE_TAG.test(`${automation.subject}\n${automation.html}\n${automation.text}`)) {
        const renewal = await this.conditions.renewal(run);
        if (!renewal) {
          await this.finishRun(run.id, 'skipped', "Not sent: their plan won't renew with a charge");
          return 'skipped';
        }
        values.next_charge = renewal.amount;
      }
    } catch (error) {
      return this.retryOrFail(run, error);
    }

    let messageId: string;
    try {
      const result = await this.sender.send(
        this.content(automation),
        { userId: run.userId, email: run.email, firstName: run.firstName, values },
        {
          kind: marketing ? 'marketing' : 'transactional',
          template: `automation-${automation.presetKey ?? 'custom'}`.replace(/_/g, '-'),
          tags: { automation: automationTag(automation) },
        },
      );
      messageId = result.messageId;
    } catch (error) {
      return this.retryOrFail(run, error);
    }
    try {
      await this.finishRun(run.id, 'sent', null, messageId);
    } catch (error) {
      this.logger.error(`Automation run ${run.id} was sent but not marked sent: ${errorMessage(error)}`);
    }
    return 'sent';
  }

  private async retryOrFail(run: EmailAutomationRunRow, error: unknown): Promise<'failed' | 'retry'> {
    if (run.attempts >= MAX_ATTEMPTS && !isThrottle(error)) {
      await this.finishRun(run.id, 'failed', errorMessage(error));
      return 'failed';
    }
    await this.drizzle.db
      .update(emailAutomationRuns)
      .set({ status: 'waiting', reason: errorMessage(error), sendAt: new Date(Date.now() + RETRY_DELAY_MS) })
      .where(eq(emailAutomationRuns.id, run.id));
    return 'retry';
  }

  private content(row: EmailAutomationRow | EmailCampaignRow): ComposedContent {
    return { format: row.format, subject: row.subject, html: row.html, text: row.text, fromName: row.fromName, replyTo: row.replyTo };
  }

  /** Event data plus what the gateway knows now: plan name and trial end date. */
  private async runValues(run: EmailAutomationRunRow): Promise<Record<string, string>> {
    const values: Record<string, string> = { ...run.data };
    if (!run.userId) return values;
    const [billing] = await this.drizzle.db.select().from(userBilling).where(eq(userBilling.userId, run.userId)).limit(1);
    if (billing) {
      const tier =
        billing.status === 'trialing'
          ? (normalizePersonalTier(billing.currentTier) ?? 'free')
          : effectivePersonalTier(billing, new Date());
      values.plan_name ??= PLAN_LABELS[tier] ?? tier;
      const trialEnd = run.data.trial_end_at ? new Date(run.data.trial_end_at) : billing.trialEndsAt;
      if (trialEnd && !Number.isNaN(trialEnd.getTime())) values.trial_end_date ??= formatDate(trialEnd);
    }
    return values;
  }

  /** Works through queued campaigns, oldest first, within this tick's budget. */
  async sendCampaigns(budget: number, rate: number): Promise<void> {
    const campaigns = await this.drizzle.db
      .select()
      .from(emailCampaigns)
      .where(inArray(emailCampaigns.status, ['queued', 'sending']))
      .orderBy(asc(emailCampaigns.queuedAt))
      .limit(5);
    const lists = campaigns.length > 0 ? await this.exclusionLists() : null;
    for (const campaign of campaigns) {
      if (budget <= 0 || !lists) return;
      if (campaign.status === 'queued') {
        await this.drizzle.db
          .update(emailCampaigns)
          .set({ status: 'sending', startedAt: campaign.startedAt ?? new Date() })
          .where(and(eq(emailCampaigns.id, campaign.id), eq(emailCampaigns.status, 'queued')));
      }
      const claimed = await this.drizzle.db.execute<{ id: string }>(sql`
        update ${emailCampaignRecipients} set status = 'sending', claimed_at = now(), attempts = attempts + 1
        where id in (
          select id from ${emailCampaignRecipients}
          where campaign_id = ${campaign.id} and status = 'pending'
            and exists (select 1 from ${emailCampaigns} c where c.id = ${campaign.id} and c.status = 'sending')
          order by created_at
          limit ${budget}
          for update skip locked
        )
        returning id`);
      const ids = claimed.rows.map((row) => row.id);
      if (ids.length > 0) {
        const recipients = await this.drizzle.db
          .select()
          .from(emailCampaignRecipients)
          .where(inArray(emailCampaignRecipients.id, ids));
        for (const [index, recipient] of recipients.entries()) {
          const outcome = await this.sendCampaignRecipient(campaign, recipient, lists);
          if (outcome !== 'skipped') {
            budget -= 1;
            await sleep(1000 / rate);
          }
          if (outcome === 'throttled') {
            await this.releaseClaims(recipients.slice(index + 1).map((row) => row.id));
            return;
          }
        }
      }
      await this.completeIfDone(campaign.id);
    }
  }

  private async releaseClaims(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.drizzle.db
      .update(emailCampaignRecipients)
      .set({ status: 'pending', attempts: sql`${emailCampaignRecipients.attempts} - 1` })
      .where(and(inArray(emailCampaignRecipients.id, ids), eq(emailCampaignRecipients.status, 'sending')));
  }

  private async sendCampaignRecipient(
    campaign: EmailCampaignRow,
    recipient: EmailCampaignRecipientRow,
    lists: ExclusionLists,
  ): Promise<'sent' | 'failed' | 'skipped' | 'retry' | 'throttled'> {
    const excluded = isExcluded(recipient.email, lists, true);
    if (excluded) {
      await this.drizzle.db
        .update(emailCampaignRecipients)
        .set({ status: 'skipped', lastError: excluded })
        .where(eq(emailCampaignRecipients.id, recipient.id));
      return 'skipped';
    }
    let messageId: string;
    try {
      const result = await this.sender.send(
        this.content(campaign),
        { userId: recipient.userId, email: recipient.email, firstName: recipient.firstName },
        { kind: 'marketing', template: campaign.campaignTag, tags: { campaign: campaign.campaignTag } },
      );
      messageId = result.messageId;
    } catch (error) {
      const throttled = isThrottle(error);
      const failed = !throttled && recipient.attempts >= MAX_ATTEMPTS;
      await this.drizzle.db
        .update(emailCampaignRecipients)
        .set({ status: failed ? 'failed' : 'pending', lastError: errorMessage(error) })
        .where(eq(emailCampaignRecipients.id, recipient.id));
      if (throttled) return 'throttled';
      return failed ? 'failed' : 'retry';
    }
    try {
      await this.drizzle.db
        .update(emailCampaignRecipients)
        .set({ status: 'sent', sentAt: new Date(), sesMessageId: messageId, lastError: null })
        .where(eq(emailCampaignRecipients.id, recipient.id));
    } catch (error) {
      this.logger.error(`Campaign recipient ${recipient.id} was sent but not marked sent: ${errorMessage(error)}`);
    }
    return 'sent';
  }

  private async completeIfDone(campaignId: string): Promise<void> {
    const [open] = await this.drizzle.db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailCampaignRecipients)
      .where(and(eq(emailCampaignRecipients.campaignId, campaignId), inArray(emailCampaignRecipients.status, ['pending', 'sending'])));
    if ((open?.count ?? 0) > 0) return;
    await this.drizzle.db
      .update(emailCampaigns)
      .set({ status: 'sent', completedAt: new Date() })
      .where(and(eq(emailCampaigns.id, campaignId), eq(emailCampaigns.status, 'sending')));
  }
}
