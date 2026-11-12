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

/**
 * Meaning match against the query's embedding, added on top of the score
 * above. Cosine similarity maps linearly from 0 at SEMANTIC_SIMILARITY_FLOOR
 * to 1 at SEMANTIC_SIMILARITY_STRONG. A strong match (0.5) then outweighs
 * type, recency and confidence together (0.3), as a keyword match does; a
 * weaker one only lifts a memory among its peers. Measured with
 * text-embedding-3-large (1536 dims), question vs. memory: "How much money do
 * we have for the launch?" / "The launch budget is 40k euros." 0.71,
 * "what's our go-to-market order for the apps?" / "Decided to ship the mobile
 * app before the web app." 0.47, "when should I book the sync with Dana?" /
 * "Prefers meetings in the morning, before noon." 0.30; unrelated pairs
 * ("hey wassup" against any memory) 0.00-0.14, so small talk adds nothing.
 */
export const SEMANTIC_WEIGHT = 0.5;
export const SEMANTIC_SIMILARITY_FLOOR = 0.25;
export const SEMANTIC_SIMILARITY_STRONG = 0.6;

/** 0..1: how strongly a cosine similarity counts as a meaning match. */
export function semanticStrength(similarity: number | null | undefined): number {
  if (similarity === null || similarity === undefined || !Number.isFinite(similarity)) return 0;
  const strength =
    (similarity - SEMANTIC_SIMILARITY_FLOOR) /
    (SEMANTIC_SIMILARITY_STRONG - SEMANTIC_SIMILARITY_FLOOR);
  return Math.min(1, Math.max(0, strength));
}

export interface RankableMemory {
  id: string;
  type: string;
  confidence: number;
  lastReferencedAt: Date;
  /** Postgres `ts_rank` against the request's query; 0 when no query or no match. */
  keywordRank: number;
  /**
   * Cosine similarity to the query's embedding. Absent when the query wasn't
   * embedded (no query, timeout, failure) or the memory has no embedding;
   * the memory then ranks exactly as by keywords alone.
   */
  semanticSimilarity?: number | null;
}

/**
 * Orders memories for injection. Memories matching the request's keywords or
 * meaning come first, strongest match first; type, recency of use and
 * confidence order the rest and break ties.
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
        WEIGHTS.confidence * confidence +
        SEMANTIC_WEIGHT * semanticStrength(row.semanticSimilarity);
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
