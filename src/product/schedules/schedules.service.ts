import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNull, lt, lte } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  scheduleRuns,
  schedules,
  type ScheduleDeadlineSpec,
  type ScheduleRecord,
  type ScheduleRunRecord,
  users,
} from '@/database/schema';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { EmailService } from '@/core/email/email.service';
import { computeNextRunAt } from './schedule-next-run';
import { toCustomerFacingRunError } from './schedule-run-error';
import type {
  CompleteScheduleRunDto,
  CreateScheduleDto,
  DeliverScheduleEmailDto,
  ScheduleResponse,
  ScheduleRunResponse,
  UpdateScheduleDto,
} from './schedules.types';

const SCHEDULE_TRIGGER_EVENT = 'schedule.trigger';
const SCHEDULE_ICON_GENERATE_EVENT = 'schedule.icon.generate';

/**
 * A run the worker never claimed is dead, not late: the Inngest event was either
 * dropped or consumed by a workflow that failed to call back. Reap it so the user
 * sees a failure instead of a permanent spinner.
 */
const PENDING_RUN_TIMEOUT_MS = 15 * 60 * 1000;
const RUNNING_RUN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const PENDING_RUN_TIMEOUT_ERROR =
  'Run was never picked up by the worker. Check that the meeting service is reachable and its Inngest app is synced.';
const RUNNING_RUN_TIMEOUT_ERROR = 'Run timed out before reporting a result.';
const ACTIVE_RUN_STATUSES = ['pending', 'running'] as const;

@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inngestService: InngestService,
    private readonly emailService: EmailService,
  ) {}

  async createSchedule(
    userId: string,
    organizationId: string,
    dto: CreateScheduleDto,
  ): Promise<ScheduleResponse> {
    const nextRunAt = computeNextRunAt(dto.scheduleSpec, dto.timezone ?? 'UTC');
    if (!nextRunAt && dto.status !== 'paused') {
      throw new BadRequestException('Could not compute nextRunAt from scheduleSpec');
    }

    const [row] = await this.drizzle.db
      .insert(schedules)
      .values({
        userId,
        organizationId,
        kind: dto.kind,
        name: dto.name,
        prompt: dto.prompt,
        timezone: dto.timezone ?? 'UTC',
        scheduleSpec: dto.scheduleSpec,
        deadlineSpec: dto.deadlineSpec ?? null,
        trustMode: dto.trustMode ?? 'auto_execute',
        delivery: dto.delivery ?? { inbox: true },
        context: dto.context ?? null,
        source: dto.source ?? 'chat',
        sourceMeetingId: dto.sourceMeetingId ?? null,
        status: dto.status ?? 'active',
        nextRunAt,
      })
      .returning();

    this.logger.log(`Created schedule ${row.id} for user ${userId}`);

    // Fire-and-forget icon generation — never block create on image gen.
    void this.inngestService
      .send({
        name: SCHEDULE_ICON_GENERATE_EVENT,
        data: {
          scheduleId: row.id,
          organizationId: row.organizationId,
          name: row.name,
          prompt: row.prompt,
          kind: row.kind,
        },
      })
      .catch((error) => {
        this.logger.warn(
          `Failed to enqueue schedule.icon.generate for ${row.id}: ${String(error)}`,
        );
      });

    return this.formatSchedule(row);
  }

  async listSchedules(userId: string): Promise<ScheduleResponse[]> {
    const rows = await this.drizzle.db
      .select()
      .from(schedules)
      .where(eq(schedules.userId, userId))
      .orderBy(desc(schedules.createdAt));

    const latestBySchedule = await this.latestRunsByScheduleIds(rows.map((row) => row.id));
    return rows.map((row) =>
      this.formatSchedule(row, latestBySchedule.get(row.id) ?? null),
    );
  }

  async getSchedule(scheduleId: string, userId: string): Promise<ScheduleResponse> {
    const row = await this.requireSchedule(scheduleId, userId);
    const latestBySchedule = await this.latestRunsByScheduleIds([row.id]);
    return this.formatSchedule(row, latestBySchedule.get(row.id) ?? null);
  }

  async updateSchedule(
    scheduleId: string,
    userId: string,
    dto: UpdateScheduleDto,
  ): Promise<ScheduleResponse> {
    const existing = await this.requireSchedule(scheduleId, userId);
    const scheduleSpec = dto.scheduleSpec ?? existing.scheduleSpec;
    const timezone = dto.timezone ?? existing.timezone;

    let nextRunAt = existing.nextRunAt;
    if (dto.scheduleSpec || dto.timezone || dto.status === 'active') {
      nextRunAt = computeNextRunAt(scheduleSpec, timezone);
    }
    if (dto.status === 'paused' || dto.status === 'completed') {
      // Keep nextRunAt as-is for resume, but paused/completed won't dispatch.
    }

    const [row] = await this.drizzle.db
      .update(schedules)
      .set({
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.prompt !== undefined ? { prompt: dto.prompt } : {}),
        ...(dto.timezone !== undefined ? { timezone: dto.timezone } : {}),
        ...(dto.scheduleSpec !== undefined ? { scheduleSpec: dto.scheduleSpec } : {}),
        ...(dto.deadlineSpec !== undefined ? { deadlineSpec: dto.deadlineSpec } : {}),
        ...(dto.trustMode !== undefined ? { trustMode: dto.trustMode } : {}),
        ...(dto.delivery !== undefined ? { delivery: dto.delivery } : {}),
        ...(dto.context !== undefined ? { context: dto.context } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        nextRunAt,
      })
      .where(and(eq(schedules.id, scheduleId), eq(schedules.userId, userId)))
      .returning();

    const latestBySchedule = await this.latestRunsByScheduleIds([row.id]);
    return this.formatSchedule(row, latestBySchedule.get(row.id) ?? null);
  }

  async updateScheduleIcon(
    scheduleId: string,
    iconUrl: string,
  ): Promise<ScheduleResponse> {
    const [row] = await this.drizzle.db
      .update(schedules)
      .set({ iconUrl })
      .where(eq(schedules.id, scheduleId))
      .returning();

    if (!row) {
      throw new NotFoundException('Schedule not found');
    }

    return this.formatSchedule(row);
  }

  /**
   * Queue a transactional email for a schedule run when delivery.email is set.
   * The `email_log` dedupe key prevents duplicate sends across retries.
   */
  async deliverRunEmail(dto: DeliverScheduleEmailDto): Promise<void> {
    const appBase =
      process.env.APP_URL || process.env.FRONTEND_URL || null;
    const actionUrl = appBase
      ? `${appBase.replace(/\/$/, '')}/schedules/${dto.scheduleId}`
      : undefined;

    const failed = dto.status === 'failed';

    await this.emailService.sendTransactional({
      userId: dto.userId,
      organizationId: dto.organizationId,
      transactionalKind: failed ? 'SCHEDULE_RUN_FAILED' : 'SCHEDULE_RUN',
      dedupeKey: `schedule-run-email:${dto.runId}:${dto.status}`,
      title: dto.title,
      // Failure text from the worker is an ops diagnostic; never email it raw.
      description: failed
        ? (toCustomerFacingRunError(dto.description) ?? undefined)
        : dto.description,
      actionUrl,
      metadata: {
        scheduleId: dto.scheduleId,
        runId: dto.runId,
        scheduleName: dto.scheduleName,
        timezone: dto.timezone,
        recurring: dto.recurring,
        sentAt: new Date().toISOString(),
      },
    });
  }

  async deleteSchedule(scheduleId: string, userId: string): Promise<void> {
    await this.requireSchedule(scheduleId, userId);
    await this.drizzle.db
      .delete(schedules)
      .where(and(eq(schedules.id, scheduleId), eq(schedules.userId, userId)));
  }

  async listRuns(scheduleId: string, userId: string): Promise<ScheduleRunResponse[]> {
    await this.requireSchedule(scheduleId, userId);
    const rows = await this.drizzle.db
      .select()
      .from(scheduleRuns)
      .where(eq(scheduleRuns.scheduleId, scheduleId))
      .orderBy(desc(scheduleRuns.scheduledFor))
      .limit(50);

    return rows.map((row) => this.formatRun(row));
  }

  async getRunInternal(runId: string): Promise<{
    run: ScheduleRunResponse;
    schedule: ScheduleResponse;
    user: { name: string | null };
  }> {
    const [run] = await this.drizzle.db
      .select()
      .from(scheduleRuns)
      .where(eq(scheduleRuns.id, runId))
      .limit(1);

    if (!run) {
      throw new NotFoundException('Schedule run not found');
    }

    const [schedule] = await this.drizzle.db
      .select()
      .from(schedules)
      .where(eq(schedules.id, run.scheduleId))
      .limit(1);

    if (!schedule) {
      throw new NotFoundException('Schedule not found');
    }

    // The headless agent addresses the reader by name.
    const [owner] = await this.drizzle.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, schedule.userId))
      .limit(1);

    return {
      run: this.formatRun(run),
      schedule: this.formatSchedule(schedule),
      user: { name: owner?.name ?? null },
    };
  }

  async markRunRunning(runId: string): Promise<ScheduleRunResponse> {
    // Inngest retries the mark-running step; keep the original startedAt.
    const [row] = await this.drizzle.db
      .update(scheduleRuns)
      .set({ status: 'running', startedAt: new Date() })
      .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.status, 'pending')))
      .returning();

    if (row) return this.formatRun(row);

    const [existing] = await this.drizzle.db
      .select()
      .from(scheduleRuns)
      .where(eq(scheduleRuns.id, runId))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Schedule run not found');
    }

    return this.formatRun(existing);
  }

  /**
   * User-initiated dismissal of a run that is stuck in `pending`/`running`.
   * Finished runs are history and cannot be removed.
   */
  async cancelRun(scheduleId: string, runId: string, userId: string): Promise<void> {
    await this.requireSchedule(scheduleId, userId);

    const [deleted] = await this.drizzle.db
      .delete(scheduleRuns)
      .where(
        and(
          eq(scheduleRuns.id, runId),
          eq(scheduleRuns.scheduleId, scheduleId),
          inArray(scheduleRuns.status, [...ACTIVE_RUN_STATUSES]),
        ),
      )
      .returning({ id: scheduleRuns.id });

    if (deleted) {
      this.logger.log(`Run ${runId} cancelled by user ${userId}`);
      return;
    }

    const [existing] = await this.drizzle.db
      .select({ status: scheduleRuns.status })
      .from(scheduleRuns)
      .where(and(eq(scheduleRuns.id, runId), eq(scheduleRuns.scheduleId, scheduleId)))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Schedule run not found');
    }
    throw new BadRequestException(`Cannot cancel a run that already ${existing.status}.`);
  }

  /**
   * Fail runs that never left `pending` or never finished `running`.
   * Runs from the same cron tick as this reaper are still fresh, so the pending
   * window is comfortably longer than the cron interval.
   */
  async reapStaleRuns(now = new Date()): Promise<{ pending: number; running: number }> {
    const pendingCutoff = new Date(now.getTime() - PENDING_RUN_TIMEOUT_MS);
    const runningCutoff = new Date(now.getTime() - RUNNING_RUN_TIMEOUT_MS);

    const reapedPending = await this.drizzle.db
      .update(scheduleRuns)
      .set({ status: 'failed', error: PENDING_RUN_TIMEOUT_ERROR, completedAt: now })
      .where(
        and(
          eq(scheduleRuns.status, 'pending'),
          isNull(scheduleRuns.startedAt),
          lt(scheduleRuns.createdAt, pendingCutoff),
          lte(scheduleRuns.scheduledFor, pendingCutoff),
        ),
      )
      .returning({ id: scheduleRuns.id });

    const reapedRunning = await this.drizzle.db
      .update(scheduleRuns)
      .set({ status: 'failed', error: RUNNING_RUN_TIMEOUT_ERROR, completedAt: now })
      .where(
        and(eq(scheduleRuns.status, 'running'), lt(scheduleRuns.startedAt, runningCutoff)),
      )
      .returning({ id: scheduleRuns.id });

    const result = { pending: reapedPending.length, running: reapedRunning.length };
    if (result.pending > 0 || result.running > 0) {
      this.logger.warn(`reapStaleRuns: ${JSON.stringify(result)}`);
    }
    return result;
  }

  async completeRun(
    runId: string,
    dto: CompleteScheduleRunDto,
  ): Promise<ScheduleRunResponse> {
    const [row] = await this.drizzle.db
      .update(scheduleRuns)
      .set({
        status: dto.status,
        completedAt: new Date(),
        output: dto.output ?? null,
        steps: dto.steps ?? [],
        error: dto.error ?? null,
      })
      .where(eq(scheduleRuns.id, runId))
      .returning();

    if (!row) {
      throw new NotFoundException('Schedule run not found');
    }

    await this.drizzle.db
      .update(schedules)
      .set({ lastRunAt: new Date() })
      .where(eq(schedules.id, row.scheduleId));

    return this.formatRun(row);
  }

  /**
   * Manual "Run now" — creates an ad-hoc run without advancing nextRunAt.
   */
  async triggerRunNow(
    scheduleId: string,
    userId: string,
  ): Promise<{ run: ScheduleRunResponse }> {
    const schedule = await this.requireSchedule(scheduleId, userId);

    if (schedule.status === 'paused') {
      throw new BadRequestException('Cannot run a paused schedule. Resume it first.');
    }
    if (schedule.status === 'completed') {
      throw new BadRequestException('Cannot run a completed one-shot schedule.');
    }

    const scheduledFor = new Date();
    // Unique constraint is (scheduleId, scheduledFor). Truncate to second so
    // rapid double-clicks collide and onConflictDoNothing can dedupe.
    scheduledFor.setMilliseconds(0);
    const deadlineAt = this.resolveDeadline(schedule.deadlineSpec, scheduledFor);

    const [run] = await this.drizzle.db
      .insert(scheduleRuns)
      .values({
        scheduleId: schedule.id,
        organizationId: schedule.organizationId,
        userId: schedule.userId,
        scheduledFor,
        status: 'pending',
        deadlineAt,
      })
      .onConflictDoNothing()
      .returning();

    if (!run) {
      throw new BadRequestException('A run was already triggered for this second. Try again.');
    }

    try {
      await this.inngestService.send({
        name: SCHEDULE_TRIGGER_EVENT,
        data: {
          scheduleId: schedule.id,
          runId: run.id,
          organizationId: schedule.organizationId,
          userId: schedule.userId,
          kind: schedule.kind,
          prompt: schedule.prompt,
          trustMode: schedule.trustMode,
          delivery: schedule.delivery,
          context: schedule.context,
          deadlineAt: deadlineAt?.toISOString() ?? null,
          scheduledFor: scheduledFor.toISOString(),
        },
      });
    } catch (error) {
      this.logger.error(
        `Failed to emit schedule.trigger for manual run ${run.id}: ${String(error)}`,
      );
      await this.drizzle.db
        .update(scheduleRuns)
        .set({
          status: 'failed',
          error: `Failed to enqueue: ${String(error)}`,
          completedAt: new Date(),
        })
        .where(eq(scheduleRuns.id, run.id));
      throw new BadRequestException('Failed to enqueue schedule run');
    }

    this.logger.log(`Manual run ${run.id} triggered for schedule ${schedule.id}`);
    return { run: this.formatRun(run) };
  }

  /**
   * Cron entrypoint (EventBridge Scheduler on PROD, systemd timer on DEV): claim due schedules, create run rows, emit Inngest events.
   */
  async dispatchDueSchedules(input?: {
    batchSize?: number;
  }): Promise<{ claimed: number; emitted: number; skipped: number }> {
    const batchSize = input?.batchSize ?? 50;
    const now = new Date();
    let claimed = 0;
    let emitted = 0;
    let skipped = 0;

    const due = await this.drizzle.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.status, 'active'), lte(schedules.nextRunAt, now)))
      .orderBy(schedules.nextRunAt)
      .limit(batchSize);

    for (const schedule of due) {
      const scheduledFor = schedule.nextRunAt ?? now;

      let run: ScheduleRunRecord | undefined;
      try {
        run = await this.insertRun(schedule, scheduledFor);
      } catch (error) {
        this.logger.warn(
          `Failed to insert schedule run for ${schedule.id}: ${String(error)}`,
        );
        skipped += 1;
        continue;
      }

      claimed += 1;

      const nextRunAt =
        schedule.kind === 'ONE_SHOT'
          ? null
          : computeNextRunAt(schedule.scheduleSpec, schedule.timezone, scheduledFor);

      await this.drizzle.db
        .update(schedules)
        .set({
          nextRunAt,
          ...(schedule.kind === 'ONE_SHOT' ? { status: 'completed' as const } : {}),
        })
        .where(eq(schedules.id, schedule.id));

      try {
        await this.emitRun(schedule, run, scheduledFor);
        emitted += 1;
      } catch (error) {
        this.logger.error(
          `Failed to emit schedule.trigger for run ${run.id}: ${String(error)}`,
        );
        skipped += 1;
      }
    }

    this.logger.log(
      `dispatchDueSchedules: due=${due.length} claimed=${claimed} emitted=${emitted} skipped=${skipped}`,
    );

    return { claimed, emitted, skipped };
  }

  private async insertRun(
    schedule: ScheduleRecord,
    scheduledFor: Date,
  ): Promise<ScheduleRunRecord> {
    const deadlineAt = this.resolveDeadline(schedule.deadlineSpec, scheduledFor);
    let attemptFor = scheduledFor;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const [inserted] = await this.drizzle.db
        .insert(scheduleRuns)
        .values({
          scheduleId: schedule.id,
          organizationId: schedule.organizationId,
          userId: schedule.userId,
          scheduledFor: attemptFor,
          status: 'pending',
          deadlineAt,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted) return inserted;
      attemptFor = new Date(attemptFor.getTime() + 1);
    }

    throw new BadRequestException('Could not start a run for this routine');
  }

  private async emitRun(
    schedule: ScheduleRecord,
    run: ScheduleRunRecord,
    scheduledFor: Date,
  ): Promise<void> {
    try {
      await this.inngestService.emitScheduleTrigger({
        scheduleId: schedule.id,
        runId: run.id,
        organizationId: schedule.organizationId,
        userId: schedule.userId,
        kind: schedule.kind,
        prompt: schedule.prompt,
        trustMode: schedule.trustMode,
        delivery: schedule.delivery,
        context: schedule.context,
        deadlineAt: run.deadlineAt?.toISOString() ?? null,
        scheduledFor: scheduledFor.toISOString(),
      });
    } catch (error) {
      await this.drizzle.db
        .update(scheduleRuns)
        .set({
          status: 'failed',
          error: `Failed to enqueue: ${String(error)}`,
          completedAt: new Date(),
        })
        .where(eq(scheduleRuns.id, run.id));
      throw error;
    }
  }

  private async latestRunsByScheduleIds(
    scheduleIds: string[],
  ): Promise<Map<string, ScheduleRunRecord>> {
    const latest = new Map<string, ScheduleRunRecord>();
    if (scheduleIds.length === 0) return latest;

    const rows = await this.drizzle.db
      .select()
      .from(scheduleRuns)
      .where(inArray(scheduleRuns.scheduleId, scheduleIds))
      .orderBy(desc(scheduleRuns.scheduledFor));

    for (const row of rows) {
      if (!latest.has(row.scheduleId)) {
        latest.set(row.scheduleId, row);
      }
    }

    return latest;
  }

  private resolveDeadline(
    deadlineSpec: ScheduleDeadlineSpec | null | undefined,
    scheduledFor: Date,
  ): Date | null {
    if (!deadlineSpec) return null;
    if (deadlineSpec.type === 'absolute') {
      const at = new Date(String(deadlineSpec.value));
      return Number.isNaN(at.getTime()) ? null : at;
    }
    const hours = Number(deadlineSpec.value);
    if (!Number.isFinite(hours) || hours <= 0) return null;
    return new Date(scheduledFor.getTime() + hours * 60 * 60 * 1000);
  }

  private async requireSchedule(
    scheduleId: string,
    userId: string,
  ): Promise<ScheduleRecord> {
    const [row] = await this.drizzle.db
      .select()
      .from(schedules)
      .where(and(eq(schedules.id, scheduleId), eq(schedules.userId, userId)))
      .limit(1);

    if (!row) {
      throw new NotFoundException('Schedule not found');
    }

    return row;
  }

  private formatSchedule(
    row: ScheduleRecord,
    lastRun?: ScheduleRunRecord | null,
  ): ScheduleResponse {
    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId,
      kind: row.kind,
      name: row.name,
      prompt: row.prompt,
      iconUrl: row.iconUrl ?? null,
      status: row.status,
      timezone: row.timezone,
      scheduleSpec: row.scheduleSpec,
      deadlineSpec: row.deadlineSpec,
      trustMode: row.trustMode,
      delivery: row.delivery,
      context: row.context,
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastRun: lastRun ? this.formatRun(lastRun) : null,
      source: row.source,
      sourceMeetingId: row.sourceMeetingId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private formatRun(row: ScheduleRunRecord): ScheduleRunResponse {
    return {
      id: row.id,
      scheduleId: row.scheduleId,
      organizationId: row.organizationId,
      userId: row.userId,
      scheduledFor: row.scheduledFor.toISOString(),
      status: row.status,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      deadlineAt: row.deadlineAt?.toISOString() ?? null,
      output: row.output,
      steps: row.steps ?? [],
      error: toCustomerFacingRunError(row.error),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
