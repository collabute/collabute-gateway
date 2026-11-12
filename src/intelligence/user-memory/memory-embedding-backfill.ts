import type { MemoryEmbeddingBackfillTarget } from './user-memory.repository';
import { memoryEmbeddingText } from './user-memory.text';
import type { MemoryEmbedder } from './user-memory.types';

/** Memories embedded per request; EmbeddingService takes at most 20 texts. */
export const DEFAULT_BACKFILL_BATCH_SIZE = 20;
export const MAX_BACKFILL_BATCH_SIZE = 20;
/** Batches in a row whose embedding call failed before the run gives up. */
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
  /** Rows whose embedding call failed; still null, so a rerun retries them. */
  failed: number;
}

/**
 * Embeds every memory whose `embedding` is null, `batchSize` at a time, in id
 * order. Idempotent: it only writes rows still without an embedding and
 * whose text is unchanged since they were read, so it can be rerun or run
 * beside live writes. A dry run reads and counts, and neither embeds nor writes.
 */
export async function backfillMemoryEmbeddings(options: {
  target: MemoryEmbeddingBackfillTarget;
  embedder: MemoryEmbedder | null;
  dryRun: boolean;
  batchSize?: number;
  log?: (line: string) => void;
}): Promise<BackfillStats> {
  const { target, dryRun } = options;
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
  };

  let afterId: string | null = null;
  let failedInARow = 0;
  for (;;) {
    const rows = await target.listMissingEmbeddings(afterId, batchSize);
    if (rows.length === 0) break;
    afterId = rows[rows.length - 1].id;
    stats.batches += 1;

    if (dryRun || !embedder) {
      stats.wouldEmbed += rows.length;
      continue;
    }

    let vectors: number[][];
    try {
      vectors = await embedder.embedBatch(rows.map((row) => memoryEmbeddingText(row)));
      if (vectors.length !== rows.length) {
        throw new Error(`expected ${rows.length} embeddings, got ${vectors.length}`);
      }
    } catch (error) {
      stats.failed += rows.length;
      failedInARow += 1;
      log(`Batch ${stats.batches} failed: ${error instanceof Error ? error.message : error}`);
      if (failedInARow >= MAX_CONSECUTIVE_FAILED_BATCHES) {
        throw new Error(
          `Stopped after ${failedInARow} failed batches in a row (${stats.embedded} embedded so far)`,
        );
      }
      continue;
    }
    failedInARow = 0;

    for (const [i, row] of rows.entries()) {
      if (await target.setEmbedding(row, vectors[i])) stats.embedded += 1;
      else stats.skipped += 1;
    }
    log(`Batch ${stats.batches}: ${stats.embedded} embedded, ${stats.skipped} skipped so far`);
  }
  return stats;
}
