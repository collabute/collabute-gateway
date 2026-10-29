import neo4j from 'neo4j-driver';
import {
  USER_MEMORY_SOURCES,
  USER_MEMORY_TYPES,
  type NewUserMemory,
  type UserMemorySource,
  type UserMemoryType,
} from '@/database/schema';
import type { LegacyMemoryCopyTarget } from './user-memory.repository';
import { uniqueMemoryName } from './user-memory.service';
import {
  deriveMemoryDescription,
  deriveMemoryName,
  deriveMemoryTitle,
  memoryFingerprint,
} from './user-memory.text';

/**
 * The one-off copy of Flow's memories from Memgraph (AgentMemory nodes) into
 * `user_memories`. Keyed by `legacy_memgraph_id`, so re-running only copies
 * what is missing. Run through scripts/copy-memgraph-memories.ts; see
 * docs/memgraph-memory-copy.md.
 */

export const DEFAULT_COPY_BATCH_SIZE = 500;

/** The part of a neo4j/Memgraph session the copy uses. */
export interface GraphSessionLike {
  run(
    cypher: string,
    params?: Record<string, unknown>,
  ): Promise<{ records: Array<{ get(key: string): unknown }> }>;
}

/** An AgentMemory node's properties, as Memgraph returns them. */
export interface LegacyMemoryRecord {
  id: unknown;
  userId: unknown;
  organizationId: unknown;
  type: unknown;
  content: unknown;
  source: unknown;
  confidence: unknown;
  conversationId: unknown;
  createdAt: unknown;
  lastReferencedAt: unknown;
  expiresAt: unknown;
}

const LEGACY_FIELDS: Array<keyof LegacyMemoryRecord> = [
  'id',
  'userId',
  'organizationId',
  'type',
  'content',
  'source',
  'confidence',
  'conversationId',
  'createdAt',
  'lastReferencedAt',
  'expiresAt',
];

export const READ_LEGACY_MEMORIES_CYPHER = `
  MATCH (m:AgentMemory)
  WHERE m.id > $after
  RETURN ${LEGACY_FIELDS.map((field) => `m.${field} AS ${field}`).join(', ')}
  ORDER BY m.id
  LIMIT $limit
`;

export type LegacyCopyRow = Omit<NewUserMemory, 'name'> & {
  userId: string;
  legacyMemgraphId: string;
  type: UserMemoryType;
  contentFingerprint: string;
};

export type LegacySkipReason = 'invalid' | 'empty' | 'expired';

export type LegacyMapResult =
  | { kind: 'copy'; row: LegacyCopyRow }
  | { kind: 'skip'; reason: LegacySkipReason };

/** Every AgentMemory node, in id order, `batchSize` at a time. */
export async function* readLegacyMemories(
  session: GraphSessionLike,
  batchSize = DEFAULT_COPY_BATCH_SIZE,
): AsyncGenerator<LegacyMemoryRecord[]> {
  let after = '';
  while (true) {
    const result = await session.run(READ_LEGACY_MEMORIES_CYPHER, {
      after,
      limit: neo4j.int(batchSize),
    });
    const batch = result.records.map(
      (record) =>
        Object.fromEntries(
          LEGACY_FIELDS.map((field) => [field, record.get(field)]),
        ) as unknown as LegacyMemoryRecord,
    );
    if (batch.length === 0) return;
    yield batch;
    if (batch.length < batchSize) return;
    after = String(batch[batch.length - 1].id);
  }
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const maybeInt = value as { toNumber?: () => number } | null | undefined;
  if (typeof maybeInt?.toNumber === 'function') return maybeInt.toNumber();
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * A Memgraph temporal value as a Date. Handles JS dates, driver DateTime
 * objects, and ISO-like strings with nanoseconds, a zone id suffix
 * (`[Etc/UTC]`) or no zone at all (LocalDateTime, read as UTC).
 */
export function legacyDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  // Zoned values carry their offset; a LocalDateTime's toStandardDate() would
  // read it in this machine's zone, so it goes through the string form as UTC.
  if (neo4j.isDateTime(value as object)) {
    try {
      const date = (value as { toStandardDate(): Date }).toStandardDate();
      if (!Number.isNaN(date.getTime())) return date;
    } catch {
      // A zone id without an offset: fall through to the string form.
    }
  }
  if (typeof value === 'number') return new Date(value);

  const raw = String(value)
    .trim()
    .replace(/\[[^\]]+\]$/, '')
    .replace(/(\.\d{3})\d+/, '$1');
  const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? null : date;
}

function memoryType(value: unknown): UserMemoryType {
  return (USER_MEMORY_TYPES as readonly unknown[]).includes(value)
    ? (value as UserMemoryType)
    : 'context';
}

function memorySource(value: unknown): UserMemorySource {
  return (USER_MEMORY_SOURCES as readonly unknown[]).includes(value)
    ? (value as UserMemorySource)
    : 'conversation';
}

/**
 * Maps one AgentMemory node to a `user_memories` row. Unknown types read as
 * `context` and unknown sources as `conversation`; confidence is clamped to
 * 0..1. Nodes without an id or user, with no content, or already expired are
 * skipped. The name is chosen at insert time, per user.
 */
export function mapLegacyMemory(record: LegacyMemoryRecord, now: Date): LegacyMapResult {
  const legacyId = text(record.id);
  const userId = text(record.userId);
  if (!legacyId || !userId) return { kind: 'skip', reason: 'invalid' };

  const body = text(record.content);
  if (!body) return { kind: 'skip', reason: 'empty' };

  const expiresAt = legacyDate(record.expiresAt);
  if (expiresAt && expiresAt <= now) return { kind: 'skip', reason: 'expired' };

  const createdAt = legacyDate(record.createdAt) ?? now;
  const lastReferencedAt = legacyDate(record.lastReferencedAt) ?? createdAt;
  const confidence = toNumber(record.confidence);

  return {
    kind: 'copy',
    row: {
      userId,
      organizationId: text(record.organizationId),
      legacyMemgraphId: legacyId,
      title: deriveMemoryTitle(body),
      description: deriveMemoryDescription(body),
      type: memoryType(record.type),
      body,
      source: memorySource(record.source),
      confidence: confidence === null ? 0.5 : Math.min(1, Math.max(0, confidence)),
      contentFingerprint: memoryFingerprint(body),
      conversationId: text(record.conversationId),
      expiresAt,
      lastReferencedAt,
      createdAt,
      updatedAt: createdAt,
    },
  };
}

export interface CopyStats {
  dryRun: boolean;
  /** AgentMemory nodes read from Memgraph. */
  read: number;
  /** Distinct existing users that have at least one memory to copy. */
  usersWithMemories: number;
  /** Inserted now (in a dry run: would be inserted). */
  copied: number;
  /** Already in Postgres from an earlier run. */
  alreadyPresent: number;
  skipped: { missingUser: number } & Record<LegacySkipReason, number>;
  /** Copied plus already present, per memory type. */
  perType: Record<string, number>;
}

function groupByUser(rows: LegacyCopyRow[]): Map<string, LegacyCopyRow[]> {
  const byUser = new Map<string, LegacyCopyRow[]>();
  for (const row of rows) {
    byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
  }
  return byUser;
}

/**
 * Users that exist and the memories to copy for them, for one batch; counts
 * skips into `stats`.
 */
async function eligibleRows(
  batch: LegacyMemoryRecord[],
  target: LegacyMemoryCopyTarget,
  now: Date,
  stats: CopyStats,
): Promise<LegacyCopyRow[]> {
  const rows: LegacyCopyRow[] = [];
  for (const record of batch) {
    const mapped = mapLegacyMemory(record, now);
    if (mapped.kind === 'skip') stats.skipped[mapped.reason] += 1;
    else rows.push(mapped.row);
  }

  const existing = await target.existingUserIds([...new Set(rows.map((row) => row.userId))]);
  return rows.filter((row) => {
    if (existing.has(row.userId)) return true;
    stats.skipped.missingUser += 1;
    return false;
  });
}

/**
 * Copies every AgentMemory node into `user_memories`. Idempotent: nodes
 * already copied (same `legacy_memgraph_id`) are counted, not rewritten.
 * Near-identical memories are not merged, so the copy can be verified count
 * for count. With `dryRun`, reads both stores and writes nothing.
 */
export async function copyMemgraphMemories(input: {
  session: GraphSessionLike;
  target: LegacyMemoryCopyTarget;
  dryRun?: boolean;
  batchSize?: number;
  now?: Date;
}): Promise<CopyStats> {
  const now = input.now ?? new Date();
  const dryRun = input.dryRun ?? false;
  const stats: CopyStats = {
    dryRun,
    read: 0,
    usersWithMemories: 0,
    copied: 0,
    alreadyPresent: 0,
    skipped: { missingUser: 0, invalid: 0, empty: 0, expired: 0 },
    perType: {},
  };
  const users = new Set<string>();
  const countType = (row: LegacyCopyRow) => {
    stats.perType[row.type] = (stats.perType[row.type] ?? 0) + 1;
  };

  for await (const batch of readLegacyMemories(input.session, input.batchSize)) {
    stats.read += batch.length;
    const rows = await eligibleRows(batch, input.target, now, stats);
    const present = await input.target.legacyIdsPresent(rows.map((row) => row.legacyMemgraphId));

    const missing: LegacyCopyRow[] = [];
    for (const row of rows) {
      users.add(row.userId);
      if (present.has(row.legacyMemgraphId)) {
        stats.alreadyPresent += 1;
        countType(row);
      } else {
        missing.push(row);
      }
    }

    if (dryRun) {
      stats.copied += missing.length;
      missing.forEach(countType);
      continue;
    }

    for (const [userId, userRows] of groupByUser(missing)) {
      await input.target.withUserLock(userId, async (store) => {
        for (const row of userRows) {
          const name = await uniqueMemoryName(
            store,
            userId,
            deriveMemoryName(row.body),
            row.contentFingerprint,
          );
          if (await store.insertLegacy({ ...row, name })) stats.copied += 1;
          else stats.alreadyPresent += 1;
          countType(row);
        }
      });
    }
  }

  stats.usersWithMemories = users.size;
  return stats;
}

export interface VerifyResult {
  users: number;
  memgraphTotal: number;
  postgresTotal: number;
  mismatches: Array<{ userId: string; memgraph: number; postgres: number }>;
  skipped: CopyStats['skipped'];
}

/**
 * Compares, per user, the memories the copy should have made (Memgraph nodes
 * that are valid, unexpired and belong to an existing user) with the copied
 * rows still active in Postgres.
 */
export async function verifyMemgraphCopy(input: {
  session: GraphSessionLike;
  target: LegacyMemoryCopyTarget;
  batchSize?: number;
  now?: Date;
}): Promise<VerifyResult> {
  const now = input.now ?? new Date();
  const stats: CopyStats = {
    dryRun: true,
    read: 0,
    usersWithMemories: 0,
    copied: 0,
    alreadyPresent: 0,
    skipped: { missingUser: 0, invalid: 0, empty: 0, expired: 0 },
    perType: {},
  };
  const expected = new Map<string, number>();

  for await (const batch of readLegacyMemories(input.session, input.batchSize)) {
    for (const row of await eligibleRows(batch, input.target, now, stats)) {
      expected.set(row.userId, (expected.get(row.userId) ?? 0) + 1);
    }
  }

  const actual = await input.target.countActiveLegacyByUser([...expected.keys()], now);
  const mismatches = [...expected]
    .map(([userId, memgraph]) => ({ userId, memgraph, postgres: actual.get(userId) ?? 0 }))
    .filter((entry) => entry.memgraph !== entry.postgres);

  return {
    users: expected.size,
    memgraphTotal: [...expected.values()].reduce((sum, value) => sum + value, 0),
    postgresTotal: [...actual.values()].reduce((sum, value) => sum + value, 0),
    mismatches,
    skipped: stats.skipped,
  };
}
