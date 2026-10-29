import neo4j from 'neo4j-driver';
import {
  USER_MEMORY_SOURCES,
  USER_MEMORY_TYPES,
  type NewUserMemory,
  type UserMemorySource,
  type UserMemoryType,
} from '@/database/schema';
import type { ActiveLegacyMemory, LegacyMemoryCopyTarget } from './user-memory.repository';
import { USER_MEMORY_CAP, uniqueMemoryName } from './user-memory.service';
import {
  deriveMemoryDescription,
  deriveMemoryName,
  deriveMemoryTitle,
  memoryFingerprint,
} from './user-memory.text';

/**
 * The copy of Flow's memories from Memgraph (AgentMemory nodes) into
 * `user_memories`. Keyed by `legacy_memgraph_id`: re-running copies only
 * what is missing, and skips memories removed from Postgres after they were
 * copied (tombstoned in `user_memory_legacy_tombstones`). Copied rows whose
 * Memgraph node was deleted since (a chat forgotten mid-copy) are pruned. Run through
 * scripts/copy-memgraph-memories.ts; see docs/memgraph-memory-copy.md.
 */

export const DEFAULT_COPY_BATCH_SIZE = 500;
/** How many ids each MISSING/ORPHANED report line lists. */
const REPORTED_IDS_PER_USER = 20;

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

export interface CopySkips extends Record<LegacySkipReason, number> {
  /** The user no longer exists. */
  missingUser: number;
  /** The user was deleted while the copy ran (foreign key violation on insert). */
  userDeleted: number;
  /** Removed from Postgres after an earlier copy (deleted, forgotten, expired or evicted). */
  tombstoned: number;
}

export interface UserOverCap {
  userId: string;
  /** Memories removed (in a dry run: that would be removed) to keep the user at the cap. */
  removed: number;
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
  /**
   * Memories removed by the per-user cap (USER_MEMORY_CAP) after copying (in a dry
   * run: that would be removed). Copied ones are tombstoned.
   */
  cappedOut: number;
  usersOverCap: UserOverCap[];
  /**
   * Active copied rows whose Memgraph node is gone, deleted and tombstoned
   * after the copy (in a dry run: that would be).
   */
  orphansPruned: number;
  orphans: VerifyUserIds[];
  skipped: CopySkips;
  /** Copied plus already present, per memory type. */
  perType: Record<string, number>;
}

function emptySkips(): CopySkips {
  return { missingUser: 0, userDeleted: 0, tombstoned: 0, invalid: 0, empty: 0, expired: 0 };
}

function groupByUser<T extends { userId: string }>(rows: T[]): Map<string, T[]> {
  const byUser = new Map<string, T[]>();
  for (const row of rows) {
    const list = byUser.get(row.userId);
    if (list) list.push(row);
    else byUser.set(row.userId, [row]);
  }
  return byUser;
}

/** A Postgres foreign key violation, e.g. inserting a memory for a user deleted mid-run. */
export function isForeignKeyViolation(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 5; depth += 1) {
    if ((current as { code?: unknown }).code === '23503') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Users that exist and the memories to copy for them, for one batch; counts
 * skips into `skipped`.
 */
async function eligibleRows(
  batch: LegacyMemoryRecord[],
  target: LegacyMemoryCopyTarget,
  now: Date,
  skipped: CopySkips,
): Promise<LegacyCopyRow[]> {
  const rows: LegacyCopyRow[] = [];
  for (const record of batch) {
    const mapped = mapLegacyMemory(record, now);
    if (mapped.kind === 'skip') skipped[mapped.reason] += 1;
    else rows.push(mapped.row);
  }

  const existing = await target.existingUserIds([...new Set(rows.map((row) => row.userId))]);
  return rows.filter((row) => {
    if (existing.has(row.userId)) return true;
    skipped.missingUser += 1;
    return false;
  });
}

/**
 * Copies every AgentMemory node into `user_memories`, keeping its org.
 * Idempotent: nodes already copied (same `legacy_memgraph_id`) are counted,
 * not rewritten, and tombstoned nodes (removed from Postgres after an
 * earlier copy) are skipped. After each user's inserts the per-user cap runs
 * as it does live, keeping the USER_MEMORY_CAP most recently used memories
 * and tombstoning copied ones it removes. Near-identical memories are not
 * merged, so the copy can be verified id for id. A user deleted mid-run is
 * skipped and counted. Last, orphans are pruned (see pruneLegacyOrphans).
 * With `dryRun`, reads both stores, writes nothing, and projects who would
 * go over the cap and which orphans would be pruned.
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
    cappedOut: 0,
    usersOverCap: [],
    orphansPruned: 0,
    orphans: [],
    skipped: emptySkips(),
    perType: {},
  };
  const users = new Set<string>();
  const removedByUser = new Map<string, number>();
  const toCopyByUser = new Map<string, number>();
  const countType = (row: LegacyCopyRow) => {
    stats.perType[row.type] = (stats.perType[row.type] ?? 0) + 1;
  };

  for await (const batch of readLegacyMemories(input.session, input.batchSize)) {
    stats.read += batch.length;
    const rows = await eligibleRows(batch, input.target, now, stats.skipped);
    const ids = rows.map((row) => row.legacyMemgraphId);
    const present = await input.target.legacyIdsPresent(ids);
    const tombstoned = await input.target.tombstonedLegacyIds(ids);

    const missing: LegacyCopyRow[] = [];
    for (const row of rows) {
      if (present.has(row.legacyMemgraphId)) {
        users.add(row.userId);
        stats.alreadyPresent += 1;
        countType(row);
      } else if (tombstoned.has(row.legacyMemgraphId)) {
        stats.skipped.tombstoned += 1;
      } else {
        users.add(row.userId);
        missing.push(row);
      }
    }

    if (dryRun) {
      stats.copied += missing.length;
      missing.forEach(countType);
      for (const row of missing) {
        toCopyByUser.set(row.userId, (toCopyByUser.get(row.userId) ?? 0) + 1);
      }
      continue;
    }

    for (const [userId, userRows] of groupByUser(missing)) {
      try {
        const result = await input.target.withUserLock(userId, async (store) => {
          let copied = 0;
          for (const row of userRows) {
            const name = await uniqueMemoryName(
              store,
              userId,
              deriveMemoryName(row.body),
              row.contentFingerprint,
            );
            if (await store.insertLegacy({ ...row, name })) copied += 1;
          }
          const { evicted } = await store.enforceCap(userId, USER_MEMORY_CAP, now);
          return { copied, evicted };
        });
        stats.copied += result.copied;
        stats.alreadyPresent += userRows.length - result.copied;
        userRows.forEach(countType);
        if (result.evicted > 0) {
          removedByUser.set(userId, (removedByUser.get(userId) ?? 0) + result.evicted);
        }
      } catch (error) {
        if (!isForeignKeyViolation(error)) throw error;
        users.delete(userId);
        stats.skipped.userDeleted += userRows.length;
      }
    }
  }

  if (dryRun) {
    const active = await input.target.countActiveByUser([...toCopyByUser.keys()], now);
    for (const [userId, toCopy] of toCopyByUser) {
      const over = (active.get(userId) ?? 0) + toCopy - USER_MEMORY_CAP;
      if (over > 0) removedByUser.set(userId, over);
    }
  }

  stats.usersOverCap = [...removedByUser]
    .map(([userId, removed]) => ({ userId, removed }))
    .sort((a, b) => b.removed - a.removed || a.userId.localeCompare(b.userId));
  stats.cappedOut = stats.usersOverCap.reduce((sum, entry) => sum + entry.removed, 0);
  stats.usersWithMemories = users.size;

  const pruned = await pruneLegacyOrphans({ ...input, dryRun, now });
  stats.orphansPruned = pruned.pruned;
  stats.orphans = pruned.orphaned;
  return stats;
}

export interface PruneResult {
  dryRun: boolean;
  /** Active copied rows checked against Memgraph. */
  checked: number;
  /** Rows deleted and tombstoned (in a dry run: that would be). */
  pruned: number;
  orphaned: VerifyUserIds[];
}

/**
 * Deletes active copied rows whose Memgraph node no longer exists, with a
 * `forgotten` tombstone. Forget-conversation is the only path that deletes
 * AgentMemory nodes, so a missing node means the user deleted that chat. A
 * chat forgotten while a copy runs can otherwise come back: the copy reads
 * the node, forget deletes it (no Postgres row yet, so no tombstone), then
 * the copy inserts it.
 *
 * Postgres is listed before Memgraph is read, so every node missing from the
 * read was deleted after its row was written and is safe to prune; a node
 * deleted after the read is handled by forget itself, which also deletes the
 * row. Refuses to prune anything when Memgraph has no AgentMemory nodes at
 * all, since that is far likelier a wrong GRAPH_DB_URI than every chat
 * forgotten.
 */
export async function pruneLegacyOrphans(input: {
  session: GraphSessionLike;
  target: LegacyMemoryCopyTarget;
  dryRun?: boolean;
  batchSize?: number;
  now?: Date;
}): Promise<PruneResult> {
  const now = input.now ?? new Date();
  const dryRun = input.dryRun ?? false;
  const active = await input.target.listActiveLegacy(now);
  if (active.length === 0) return { dryRun, checked: 0, pruned: 0, orphaned: [] };

  const memgraphIds = new Set<string>();
  for await (const batch of readLegacyMemories(input.session, input.batchSize)) {
    for (const record of batch) {
      if (typeof record.id === 'string') memgraphIds.add(record.id.trim());
    }
  }
  if (memgraphIds.size === 0) {
    throw new Error(
      `Memgraph has no AgentMemory nodes but Postgres has ${active.length} copied memories; ` +
        'refusing to prune them. Check GRAPH_DB_URI.',
    );
  }

  const orphans: ActiveLegacyMemory[] = active.filter(
    (row) => !memgraphIds.has(row.legacyMemgraphId),
  );
  let pruned = orphans.length;
  if (!dryRun) {
    pruned = 0;
    for (const [userId, rows] of groupByUser(orphans)) {
      pruned += await input.target.withUserLock(userId, (store) =>
        store.deleteLegacy(
          userId,
          rows.map((row) => row.legacyMemgraphId),
          'forgotten',
        ),
      );
    }
  }
  return { dryRun, checked: active.length, pruned, orphaned: reportByUser(orphans) };
}

export interface VerifyUserIds {
  userId: string;
  count: number;
  /** The first few Memgraph ids, for the report. */
  legacyIds: string[];
}

export interface VerifyResult {
  /** Existing users with at least one memory that should be in Postgres. */
  users: number;
  /** Memgraph nodes that should be in Postgres: valid, unexpired, existing user. */
  memgraphEligible: number;
  /** Of those, copied rows present in Postgres. */
  present: number;
  /** Of those, removed from Postgres after the copy (including by the cap). */
  tombstoned: number;
  /** Eligible Memgraph ids neither in Postgres nor tombstoned. Must be empty. */
  missing: VerifyUserIds[];
  /** Active copied rows in Postgres whose Memgraph node no longer exists. Must be empty. */
  orphaned: VerifyUserIds[];
  skipped: CopySkips;
}

function reportByUser(entries: Array<{ userId: string; legacyMemgraphId: string }>) {
  return [...groupByUser(entries)]
    .map(([userId, rows]) => ({
      userId,
      count: rows.length,
      legacyIds: rows.slice(0, REPORTED_IDS_PER_USER).map((row) => row.legacyMemgraphId),
    }))
    .sort((a, b) => b.count - a.count || a.userId.localeCompare(b.userId));
}

/**
 * Compares id sets, per user. Every Memgraph node the copy should have made
 * (valid, unexpired, existing user) must be in Postgres or tombstoned (which
 * covers memories the cap removed); whatever is left is `missing`. Every
 * copied row still active in Postgres must still have its Memgraph node;
 * otherwise it is `orphaned`. Both must be empty.
 */
export async function verifyMemgraphCopy(input: {
  session: GraphSessionLike;
  target: LegacyMemoryCopyTarget;
  batchSize?: number;
  now?: Date;
}): Promise<VerifyResult> {
  const now = input.now ?? new Date();
  const skipped = emptySkips();
  const memgraphIds = new Set<string>();
  const users = new Set<string>();
  const missing: LegacyCopyRow[] = [];
  let memgraphEligible = 0;
  let present = 0;
  let tombstoned = 0;

  for await (const batch of readLegacyMemories(input.session, input.batchSize)) {
    for (const record of batch) {
      if (typeof record.id === 'string') memgraphIds.add(record.id.trim());
    }
    const rows = await eligibleRows(batch, input.target, now, skipped);
    const ids = rows.map((row) => row.legacyMemgraphId);
    const inPostgres = await input.target.legacyIdsPresent(ids);
    const removed = await input.target.tombstonedLegacyIds(ids);
    memgraphEligible += rows.length;
    for (const row of rows) {
      users.add(row.userId);
      if (inPostgres.has(row.legacyMemgraphId)) present += 1;
      else if (removed.has(row.legacyMemgraphId)) tombstoned += 1;
      else missing.push(row);
    }
  }

  const orphaned = (await input.target.listActiveLegacy(now)).filter(
    (row) => !memgraphIds.has(row.legacyMemgraphId),
  );

  return {
    users: users.size,
    memgraphEligible,
    present,
    tombstoned,
    missing: reportByUser(missing),
    orphaned: reportByUser(orphaned),
    skipped,
  };
}
