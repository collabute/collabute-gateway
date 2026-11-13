import { safeErrorSummary } from './user-memory.embedding';
import type {
  MemoryEmbeddingBackfillTarget,
  MemoryMissingEmbedding,
} from './user-memory.repository';
import { memoryEmbeddingText } from './user-memory.text';
import type { MemoryEmbedder } from './user-memory.types';

/** Memories embedded per request; EmbeddingService takes at most 20 texts. */
export const DEFAULT_BACKFILL_BATCH_SIZE = 20;
export const MAX_BACKFILL_BATCH_SIZE = 20;
/** Batches in a row in which no memory could be embedded before the run gives up. */
export const MAX_CONSECUTIVE_FAILED_BATCHES = 3;

export interface BackfillStats {
  dryRun: boolean;
  /** Memories without an embedding when the run started. */
  missing: number;
  batches: number;
  /** Embeddings written (0 in a dry run). */
  embedded: number;
  /** Rows a dry run would embed. */
  wouldEmbed: number;
  /** Rows that got an embedding or new text while the batch was embedding; left as they are. */
  skipped: number;
  /** Rows that failed to embed, even alone; still null, so a rerun retries them. */
  failed: number;
  /** Ids of the rows counted in `failed`. */
  failedIds: string[];
}

/**
 * Embeds every memory whose `embedding` is null, `batchSize` at a time, in id
 * order. When a batch's request fails, its memories are retried one by one,
 * so one memory the model rejects doesn't hold back the others; those that
 * still fail are reported in `failedIds` and left for a rerun. Idempotent: it only writes rows still without an embedding and
 * whose text is unchanged since they were read, so it can be rerun or run
 * beside live writes. A dry run reads and counts, and neither embeds nor writes.
 * With `maxRows` it reads at most that many memories; once `signal` aborts it
 * aborts the request in flight, writes nothing more and returns, leaving the
 * rest for a later run.
 */
export async function backfillMemoryEmbeddings(options: {
  target: MemoryEmbeddingBackfillTarget;
  embedder: MemoryEmbedder | null;
  dryRun: boolean;
  batchSize?: number;
  maxRows?: number;
  signal?: AbortSignal;
  log?: (line: string) => void;
}): Promise<BackfillStats> {
  const { target, dryRun, signal } = options;
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
  const batchSize = options.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BACKFILL_BATCH_SIZE) {
    throw new Error(`batchSize must be 1..${MAX_BACKFILL_BATCH_SIZE}`);
  }
  const embedder = options.embedder;
  if (!dryRun && !embedder?.isAvailable()) {
    throw new Error('Embedding is not configured: set OPENROUTER_API_KEY');
  }
  const log = options.log ?? (() => undefined);

  const stats: BackfillStats = {
    dryRun,
    missing: await target.countMissingEmbeddings(),
    batches: 0,
    embedded: 0,
    wouldEmbed: 0,
    skipped: 0,
    failed: 0,
    failedIds: [],
  };

  let afterId: string | null = null;
  let failedInARow = 0;
  let read = 0;
  while (read < maxRows && !signal?.aborted) {
    const rows = await target.listMissingEmbeddings(afterId, Math.min(batchSize, maxRows - read));
    if (rows.length === 0) break;
    read += rows.length;
    afterId = rows[rows.length - 1].id;
    stats.batches += 1;

    if (dryRun || !embedder) {
      stats.wouldEmbed += rows.length;
      continue;
    }

    const vectors = await embedEach(embedder, rows, signal, (row, error) =>
      log(`Memory ${row.id} failed to embed: ${safeErrorSummary(error)}`),
    );
    if (signal?.aborted) break;
    const failedRows = rows.filter((_, i) => vectors[i] === null);
    stats.failed += failedRows.length;
    stats.failedIds.push(...failedRows.map((row) => row.id));
    if (failedRows.length === rows.length) {
      failedInARow += 1;
      if (failedInARow >= MAX_CONSECUTIVE_FAILED_BATCHES) {
        throw new Error(
          `Stopped after ${failedInARow} batches in a row failed to embed (${stats.embedded} embedded so far)`,
        );
      }
      continue;
    }
    failedInARow = 0;

    for (const [i, row] of rows.entries()) {
      const vector = vectors[i];
      if (!vector) continue;
      if (await target.setEmbedding(row, vector)) stats.embedded += 1;
      else stats.skipped += 1;
    }
    log(
      `Batch ${stats.batches}: ${stats.embedded} embedded, ${stats.skipped} skipped, ` +
        `${stats.failed} failed so far`,
    );
  }
  return stats;
}

/**
 * Embeddings for `rows` in order: one request for the batch, and if that
 * fails, one request per memory. Null where a memory failed alone, and for
 * every memory not yet embedded when `signal` aborts.
 */
async function embedEach(
  embedder: MemoryEmbedder,
  rows: MemoryMissingEmbedding[],
  signal: AbortSignal | undefined,
  onRowError: (row: MemoryMissingEmbedding, error: unknown) => void,
): Promise<Array<number[] | null>> {
  const texts = rows.map((row) => memoryEmbeddingText(row));
  // Each memory text is embedded once and kept in Postgres, so Redis needn't hold it too.
  const embedOptions = { cacheTtlSeconds: 0, ...(signal ? { signal } : {}) };
  try {
    const vectors = await embedder.embedBatch(texts, embedOptions);
    if (vectors.length === rows.length) return vectors;
  } catch {
    // Retried one by one below.
  }
  const vectors: Array<number[] | null> = [];
  for (const [i, row] of rows.entries()) {
    if (signal?.aborted) return rows.map(() => null);
    try {
      const [vector] = await embedder.embedBatch([texts[i]], embedOptions);
      vectors.push(vector ?? null);
    } catch (error) {
      if (signal?.aborted) return rows.map(() => null);
      onRowError(row, error);
      vectors.push(null);
    }
  }
  return vectors;
}
