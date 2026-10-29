import { byteLength } from './user-memory.text';
import type { UserMemoryIndex, UserMemoryIndexEntry } from './user-memory.types';

/** Index limits: what a caller can put in a prompt every turn. */
export const MEMORY_INDEX_MAX_ENTRIES = 200;
export const MEMORY_INDEX_MAX_BYTES = 25_000;

const RECENCY_HALF_LIFE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Preferences and decisions steer answers most; loose context least. */
const TYPE_WEIGHT: Record<string, number> = {
  preference: 1,
  decision: 0.85,
  fact: 0.75,
  context: 0.55,
};
const UNKNOWN_TYPE_WEIGHT = 0.5;

// A match's keyword part alone (at least 0.7 * 0.5) outweighs everything else
// together (0.3), so any match outranks every non-match.
const WEIGHTS = { keyword: 0.7, type: 0.1, recency: 0.1, confidence: 0.1 };

export interface RankableMemory {
  id: string;
  type: string;
  confidence: number;
  lastReferencedAt: Date;
  /** Postgres `ts_rank` against the request's query; 0 when no query or no match. */
  keywordRank: number;
}

/**
 * Orders memories for injection. Memories matching the request's keywords come
 * first, strongest match first; type, recency of use and confidence order the
 * rest and break ties.
 */
export function rankMemories<T extends RankableMemory>(
  rows: readonly T[],
  now: Date = new Date(),
): Array<T & { score: number }> {
  const maxRank = Math.max(0, ...rows.map((row) => row.keywordRank));

  return rows
    .map((row) => {
      const keyword =
        row.keywordRank > 0 && maxRank > 0 ? 0.5 + 0.5 * (row.keywordRank / maxRank) : 0;
      const ageDays = Math.max(0, (now.getTime() - row.lastReferencedAt.getTime()) / DAY_MS);
      const recency = Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
      const confidence = Math.min(1, Math.max(0, row.confidence));
      const type = TYPE_WEIGHT[row.type] ?? UNKNOWN_TYPE_WEIGHT;
      const score =
        WEIGHTS.keyword * keyword +
        WEIGHTS.type * type +
        WEIGHTS.recency * recency +
        WEIGHTS.confidence * confidence;
      return { ...row, score };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.lastReferencedAt.getTime() - a.lastReferencedAt.getTime() ||
        a.id.localeCompare(b.id),
    );
}

function indexLine(entry: UserMemoryIndexEntry): string {
  return `- ${entry.name} (${entry.type}): ${entry.description}`;
}

/**
 * The compact memory index: one line per memory (`name (type): description`),
 * at most 200 entries and 25 KB of text. Entries are taken in the given order,
 * so pass the most useful first.
 */
export function buildMemoryIndex(
  entries: readonly UserMemoryIndexEntry[],
  limits: { maxEntries?: number; maxBytes?: number } = {},
): UserMemoryIndex {
  const maxEntries = limits.maxEntries ?? MEMORY_INDEX_MAX_ENTRIES;
  const maxBytes = limits.maxBytes ?? MEMORY_INDEX_MAX_BYTES;

  const kept: UserMemoryIndexEntry[] = [];
  const lines: string[] = [];
  let bytes = 0;
  for (const entry of entries) {
    if (kept.length >= maxEntries) break;
    const line = indexLine(entry);
    const lineBytes = byteLength(line) + (lines.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    kept.push(entry);
    lines.push(line);
    bytes += lineBytes;
  }

  return {
    entries: kept,
    text: lines.join('\n'),
    total: entries.length,
    truncated: kept.length < entries.length,
  };
}
