import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  granolaConnections,
  granolaImportItems,
  granolaImportJobs,
  type GranolaConnection,
  type GranolaImportItem,
  type GranolaImportJob,
} from '@/database/schema';
import { CompanyBrainService } from '@/intelligence/context-graph/services/company-brain.service';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { GRANOLA_IMPORT_REQUESTED_EVENT } from '@/jobs/inngest/inngest.types';
import { GranolaApiClient, GranolaApiError } from './granola-api.client';
import { GranolaCsvParseError, parseGranolaCsv } from './granola-csv.parser';
import {
  granolaSourceRef,
  granolaTags,
  hasImportableBody,
  mapGranolaApiNote,
} from './granola-note-mapper';
import {
  GRANOLA_API_KEY_PREFIX,
  type GranolaConnectionStatus,
  type GranolaImportJobView,
  type GranolaImportPreview,
  type GranolaNormalizedNote,
} from './granola.types';

/** Preview walks the note list synchronously; cap so the request stays short. */
const PREVIEW_MAX_LIST_PAGES = 50;
const MAX_REPORTED_FAILURES = 50;
const CSV_INSERT_BATCH = 200;
const STARTABLE_STATUSES = ['draft', 'failed'] as const;

export interface GranolaBatchProgress {
  processed: number;
  remaining: number;
}

@Injectable()
export class GranolaService {
  private readonly logger = new Logger(GranolaService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly api: GranolaApiClient,
    private readonly companyBrain: CompanyBrainService,
    private readonly inngest: InngestService,
  ) {}

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async getStatus(organizationId: string, userId: string): Promise<GranolaConnectionStatus> {
    const [connection, latestJob] = await Promise.all([
      this.findConnection(organizationId, userId),
      this.findLatestJob(organizationId, userId),
    ]);
    return {
      connected: Boolean(connection?.validatedAt) && !connection?.lastError,
      keyLastFour: connection?.keyLastFour ?? null,
      validatedAt: connection?.validatedAt?.toISOString() ?? null,
      lastError: connection?.lastError ?? null,
      latestJob: latestJob ? await this.toJobView(latestJob) : null,
    };
  }

  async connect(
    organizationId: string,
    userId: string,
    apiKey: string,
  ): Promise<GranolaConnectionStatus> {
    if (!apiKey.startsWith(GRANOLA_API_KEY_PREFIX)) {
      throw new BadRequestException('Granola API keys start with "grn_".');
    }
    await this.api.validateKey(apiKey).catch((error: unknown) => {
      throw new BadRequestException(describeError(error));
    });

    const values = {
      encryptedApiKey: this.tokenEncryption.encrypt(apiKey),
      keyLastFour: apiKey.slice(-4),
      validatedAt: new Date(),
      lastError: null,
    };
    await this.drizzle.db
      .insert(granolaConnections)
      .values({ organizationId, userId, ...values })
      .onConflictDoUpdate({
        target: [granolaConnections.organizationId, granolaConnections.userId],
        set: { ...values, updatedAt: new Date() },
      });
    return this.getStatus(organizationId, userId);
  }

  async disconnect(organizationId: string, userId: string): Promise<{ success: true }> {
    await this.drizzle.db
      .delete(granolaConnections)
      .where(
        and(
          eq(granolaConnections.organizationId, organizationId),
          eq(granolaConnections.userId, userId),
        ),
      );
    return { success: true };
  }

  // ---------------------------------------------------------------------------
  // Preview (creates a draft job)
  // ---------------------------------------------------------------------------

  async previewFromApi(organizationId: string, userId: string): Promise<GranolaImportPreview> {
    const apiKey = await this.requireApiKey(organizationId, userId);
    const job = await this.reuseOrCreateDraft(organizationId, userId, 'api');

    const collected = await this.collectListPages(job, apiKey, PREVIEW_MAX_LIST_PAGES);
    const [range] = await this.drizzle.db
      .select({
        earliest: sql<string | null>`min(${granolaImportItems.metadata}->>'occurredAt')`,
        latest: sql<string | null>`max(${granolaImportItems.metadata}->>'occurredAt')`,
      })
      .from(granolaImportItems)
      .where(eq(granolaImportItems.jobId, job.id));

    const folders = await this.api
      .listAllFolders(apiKey)
      .then((list) => list.map((folder) => folder.name))
      .catch(() => [] as string[]);

    return {
      jobId: job.id,
      source: 'api',
      noteCount: collected.total,
      noteCountIsPartial: !collected.exhausted,
      earliestNoteAt: range?.earliest ?? null,
      latestNoteAt: range?.latest ?? null,
      folders,
    };
  }

  async previewFromCsv(
    organizationId: string,
    userId: string,
    csv: string,
  ): Promise<GranolaImportPreview> {
    let notes: GranolaNormalizedNote[];
    try {
      notes = parseGranolaCsv(csv);
    } catch (error) {
      if (error instanceof GranolaCsvParseError) throw new BadRequestException(error.message);
      throw error;
    }
    if (notes.length === 0) {
      throw new BadRequestException('No notes with a summary were found in this CSV.');
    }

    const job = await this.reuseOrCreateDraft(organizationId, userId, 'csv');
    await this.drizzle.db.delete(granolaImportItems).where(eq(granolaImportItems.jobId, job.id));
    await this.insertItemRows(
      notes.map((note) => ({
        jobId: job.id,
        externalId: note.externalId,
        title: note.title,
        content: note.content,
        metadata: note.metadata,
      })),
    );
    await this.drizzle.db
      .update(granolaImportJobs)
      .set({
        listExhausted: true,
        total: notes.length,
        imported: 0,
        skipped: 0,
        failed: 0,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(granolaImportJobs.id, job.id));

    const dates = notes
      .map((note) => note.metadata.occurredAt)
      .filter((value): value is string => value !== null)
      .sort();
    return {
      jobId: job.id,
      source: 'csv',
      noteCount: notes.length,
      noteCountIsPartial: false,
      earliestNoteAt: dates[0] ?? null,
      latestNoteAt: dates[dates.length - 1] ?? null,
      folders: [...new Set(notes.flatMap((note) => note.metadata.folders))],
    };
  }

  // ---------------------------------------------------------------------------
  // Job lifecycle (user-facing)
  // ---------------------------------------------------------------------------

  async startJob(
    organizationId: string,
    userId: string,
    jobId: string,
  ): Promise<GranolaImportJobView> {
    const job = await this.requireJob(organizationId, userId, jobId);
    if (job.status === 'completed') {
      throw new BadRequestException(
        'This import has already finished. Preview again to import new notes.',
      );
    }
    if (job.status === 'running') {
      return this.toJobView(job);
    }

    if (job.status === 'draft' || job.status === 'failed') {
      const [claimed] = await this.drizzle.db
        .update(granolaImportJobs)
        .set({
          status: 'queued',
          startedAt: job.startedAt ?? new Date(),
          completedAt: null,
          error: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(granolaImportJobs.id, jobId),
            eq(granolaImportJobs.organizationId, organizationId),
            eq(granolaImportJobs.userId, userId),
            inArray(granolaImportJobs.status, [...STARTABLE_STATUSES]),
          ),
        )
        .returning();
      if (!claimed) {
        return this.getJob(organizationId, userId, jobId);
      }
      if (job.status === 'failed') {
        await this.requeueFailedItems(jobId);
      }
    }

    // Unique event id so a resume is not dropped as a duplicate of the first run.
    await this.inngest.send({
      id: `granola-import/${jobId}/${Date.now()}`,
      name: GRANOLA_IMPORT_REQUESTED_EVENT,
      data: { jobId, organizationId },
    });
    return this.getJob(organizationId, userId, jobId);
  }

  async getJob(
    organizationId: string,
    userId: string,
    jobId: string,
  ): Promise<GranolaImportJobView> {
    return this.toJobView(await this.requireJob(organizationId, userId, jobId));
  }

  // ---------------------------------------------------------------------------
  // Worker steps (called from the Inngest workflow)
  // ---------------------------------------------------------------------------

  async markRunning(jobId: string): Promise<void> {
    await this.drizzle.db
      .update(granolaImportJobs)
      .set({ status: 'running', updatedAt: new Date() })
      .where(and(eq(granolaImportJobs.id, jobId), eq(granolaImportJobs.status, 'queued')));
  }

  /** API jobs: finish walking the note list the preview may have truncated. */
  async collectRemaining(jobId: string): Promise<{ total: number }> {
    const job = await this.findJobById(jobId);
    if (!job) throw new NotFoundException(`Granola import ${jobId} not found`);
    if (job.source !== 'api' || job.listExhausted) return { total: job.total };
    const apiKey = await this.requireApiKey(job.organizationId, job.userId);
    const collected = await this.collectListPages(job, apiKey, Number.POSITIVE_INFINITY);
    return { total: collected.total };
  }

  async ingestNextBatch(jobId: string, batchSize: number): Promise<GranolaBatchProgress> {
    const job = await this.findJobById(jobId);
    if (!job) throw new NotFoundException(`Granola import ${jobId} not found`);

    const pending = await this.drizzle.db
      .select()
      .from(granolaImportItems)
      .where(and(eq(granolaImportItems.jobId, jobId), eq(granolaImportItems.status, 'pending')))
      .orderBy(asc(granolaImportItems.createdAt))
      .limit(batchSize);

    const apiKey =
      job.source === 'api' ? await this.requireApiKey(job.organizationId, job.userId) : null;

    for (const item of pending) {
      await this.ingestItem(job, item, apiKey);
    }

    return { processed: pending.length, remaining: await this.countPending(jobId) };
  }

  async finalizeJob(jobId: string): Promise<void> {
    const pending = await this.countPending(jobId);
    if (pending > 0) {
      await this.failJob(
        jobId,
        'Import hit the per-run note limit. Start it again to resume remaining notes.',
      );
      return;
    }
    await this.drizzle.db
      .update(granolaImportJobs)
      .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
      .where(eq(granolaImportJobs.id, jobId));
  }

  async failJob(jobId: string, error: string): Promise<void> {
    await this.drizzle.db
      .update(granolaImportJobs)
      .set({ status: 'failed', error, completedAt: new Date(), updatedAt: new Date() })
      .where(eq(granolaImportJobs.id, jobId));
  }

  private async reuseOrCreateDraft(
    organizationId: string,
    userId: string,
    source: 'api' | 'csv',
  ): Promise<GranolaImportJob> {
    const [existing] = await this.drizzle.db
      .select()
      .from(granolaImportJobs)
      .where(
        and(
          eq(granolaImportJobs.organizationId, organizationId),
          eq(granolaImportJobs.userId, userId),
          eq(granolaImportJobs.source, source),
          eq(granolaImportJobs.status, 'draft'),
        ),
      )
      .orderBy(desc(granolaImportJobs.createdAt))
      .limit(1);
    if (existing) return existing;

    const [created] = await this.drizzle.db
      .insert(granolaImportJobs)
      .values({
        organizationId,
        userId,
        source,
        ...(source === 'csv' ? { listExhausted: true } : {}),
      })
      .returning();
    if (!created) throw new Error('Failed to create Granola import');
    return created;
  }

  private async insertItemRows(
    rows: Array<{
      jobId: string;
      externalId: string;
      title: string;
      content: string;
      metadata: GranolaNormalizedNote['metadata'];
    }>,
  ): Promise<void> {
    for (let index = 0; index < rows.length; index += CSV_INSERT_BATCH) {
      await this.drizzle.db
        .insert(granolaImportItems)
        .values(rows.slice(index, index + CSV_INSERT_BATCH));
    }
  }

  private async requeueFailedItems(jobId: string): Promise<void> {
    await this.drizzle.db
      .update(granolaImportItems)
      .set({ status: 'pending', error: null, updatedAt: new Date() })
      .where(and(eq(granolaImportItems.jobId, jobId), eq(granolaImportItems.status, 'failed')));
    await this.drizzle.db
      .update(granolaImportJobs)
      .set({ failed: 0, updatedAt: new Date() })
      .where(eq(granolaImportJobs.id, jobId));
  }

  private async countPending(jobId: string): Promise<number> {
    const [row] = await this.drizzle.db
      .select({ remaining: sql<number>`count(*)::int` })
      .from(granolaImportItems)
      .where(and(eq(granolaImportItems.jobId, jobId), eq(granolaImportItems.status, 'pending')));
    return row?.remaining ?? 0;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private async ingestItem(
    job: GranolaImportJob,
    item: GranolaImportItem,
    apiKey: string | null,
  ): Promise<void> {
    try {
      const note = await this.resolveNote(item, apiKey);
      if (!hasImportableBody(note)) {
        await this.settleItem(job.id, item.id, 'skipped', 'No summary or notes to import');
        return;
      }
      const source = await this.companyBrain.ingest({
        organizationId: job.organizationId,
        createdBy: job.userId,
        title: note.title,
        content: note.content,
        sourceType: 'notes',
        sourceRef: granolaSourceRef(note.externalId),
        idempotencyKey: granolaSourceRef(note.externalId),
        tags: granolaTags(note),
      });
      const unchanged =
        job.startedAt !== null && new Date(source.updatedAt).getTime() < job.startedAt.getTime();
      await this.settleItem(job.id, item.id, unchanged ? 'skipped' : 'imported', null);
    } catch (error) {
      const message = describeError(error);
      this.logger.warn(`Granola import item ${item.externalId} failed: ${message}`);
      await this.settleItem(job.id, item.id, 'failed', message);
    }
  }

  private async resolveNote(
    item: GranolaImportItem,
    apiKey: string | null,
  ): Promise<GranolaNormalizedNote> {
    if (item.content !== null) {
      return {
        externalId: item.externalId,
        title: item.title,
        content: item.content,
        metadata: item.metadata ?? { occurredAt: null, attendees: [], folders: [], webUrl: null },
      };
    }
    if (!apiKey) throw new Error('Note body missing and no Granola API key available');
    return mapGranolaApiNote(await this.api.getNote(apiKey, item.externalId));
  }

  private async settleItem(
    jobId: string,
    itemId: string,
    status: 'imported' | 'skipped' | 'failed',
    error: string | null,
  ): Promise<void> {
    await this.drizzle.db.transaction(async (tx) => {
      await tx
        .update(granolaImportItems)
        .set({ status, error, updatedAt: new Date() })
        .where(eq(granolaImportItems.id, itemId));
      await tx
        .update(granolaImportJobs)
        .set({
          [status]: sql`${granolaImportJobs[status]} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(granolaImportJobs.id, jobId));
    });
  }

  private async collectListPages(
    job: GranolaImportJob,
    apiKey: string,
    maxPages: number,
  ): Promise<{ total: number; exhausted: boolean }> {
    let cursor = job.listCursor;
    let exhausted = job.listExhausted;
    let total = job.total;
    let pages = 0;

    while (!exhausted && pages < maxPages) {
      const page = await this.api.listNotes(apiKey, cursor);
      pages += 1;
      if (page.items.length > 0) {
        const inserted = await this.drizzle.db
          .insert(granolaImportItems)
          .values(
            page.items.map((summary) => ({
              jobId: job.id,
              externalId: summary.id,
              title: summary.title?.trim() || 'Untitled Granola note',
              metadata: {
                occurredAt: summary.created_at ?? null,
                attendees: [],
                folders: [],
                webUrl: null,
              },
            })),
          )
          .onConflictDoNothing()
          .returning({ id: granolaImportItems.id });
        total += inserted.length;
      }
      cursor = page.hasMore ? page.cursor : null;
      exhausted = !page.hasMore || cursor === null;

      await this.drizzle.db
        .update(granolaImportJobs)
        .set({ listCursor: cursor, listExhausted: exhausted, total, updatedAt: new Date() })
        .where(eq(granolaImportJobs.id, job.id));
    }
    return { total, exhausted };
  }

  private async requireApiKey(organizationId: string, userId: string): Promise<string> {
    const connection = await this.findConnection(organizationId, userId);
    if (!connection) throw new BadRequestException('Connect Granola before importing.');
    return this.tokenEncryption.decrypt(connection.encryptedApiKey);
  }

  private async findConnection(
    organizationId: string,
    userId: string,
  ): Promise<GranolaConnection | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(granolaConnections)
      .where(
        and(
          eq(granolaConnections.organizationId, organizationId),
          eq(granolaConnections.userId, userId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async findLatestJob(
    organizationId: string,
    userId: string,
  ): Promise<GranolaImportJob | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(granolaImportJobs)
      .where(
        and(
          eq(granolaImportJobs.organizationId, organizationId),
          eq(granolaImportJobs.userId, userId),
          sql`${granolaImportJobs.status} <> 'draft'`,
        ),
      )
      .orderBy(desc(granolaImportJobs.createdAt))
      .limit(1);
    return row ?? null;
  }

  private async findJobById(jobId: string): Promise<GranolaImportJob | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(granolaImportJobs)
      .where(eq(granolaImportJobs.id, jobId))
      .limit(1);
    return row ?? null;
  }

  private async requireJob(
    organizationId: string,
    userId: string,
    jobId: string,
  ): Promise<GranolaImportJob> {
    const job = await this.findJobById(jobId);
    if (!job || job.organizationId !== organizationId || job.userId !== userId) {
      throw new NotFoundException('Granola import not found');
    }
    return job;
  }

  private async toJobView(job: GranolaImportJob): Promise<GranolaImportJobView> {
    const failures =
      job.failed > 0
        ? await this.drizzle.db
            .select({
              externalId: granolaImportItems.externalId,
              title: granolaImportItems.title,
              error: granolaImportItems.error,
            })
            .from(granolaImportItems)
            .where(
              and(eq(granolaImportItems.jobId, job.id), eq(granolaImportItems.status, 'failed')),
            )
            .orderBy(asc(granolaImportItems.updatedAt))
            .limit(MAX_REPORTED_FAILURES)
        : [];
    return {
      id: job.id,
      source: job.source,
      status: job.status,
      total: job.total,
      imported: job.imported,
      skipped: job.skipped,
      failed: job.failed,
      error: job.error,
      startedAt: job.startedAt?.toISOString() ?? null,
      completedAt: job.completedAt?.toISOString() ?? null,
      failures: failures.map((failure) => ({
        ...failure,
        error: failure.error ?? 'Unknown error',
      })),
    };
  }
}

function describeError(error: unknown): string {
  if (error instanceof GranolaApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
