import neo4j from 'neo4j-driver';
import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { getTableName, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { loadEnv } from '@/core/config/env';
import { createDatabasePoolConfig } from '@/database/pool';
import * as schema from '@/database/schema';
import {
  companyBrainChunks,
  companyBrainSources,
  contextBlockerSignals,
  contextDecisionRequests,
  contextDecisions,
  contextSuggestionOutcomes,
  documentChatContexts,
  hubDocumentSections,
  memgraphCopyMarkers,
  hubDocuments,
  organizationContexts,
} from '@/database/schema/context-memory';
import { graphDbAuthToken, graphDbDriverConfig, resolveGraphDbConfig } from './memgraph-connection';
import { legacyDate, type GraphSessionLike } from './memgraph-memory-copy';
import {
  USAGE_EXIT_CODE,
  applyRefusal,
  describeCopyTarget,
  memgraphRefusal,
} from './memgraph-memory-copy.cli';

const USAGE = `Copy org memory (documents, company brain, decisions, blockers, decision
requests, suggestion outcomes, organization context) from Memgraph into
Postgres.

Usage: tsx scripts/copy-memgraph-context.ts [--dry-run | --apply | --verify]
         [--confirm=<postgres host>] [--confirm-memgraph=<memgraph host>]

  --dry-run           (default) count what Memgraph holds; writes nothing
  --apply             insert every node not in Postgres yet (rows already there
                      are left alone). Documents are copied once: after any of
                      them is in Postgres, re-runs skip documents, so one a
                      user deleted since is not brought back. Needs --confirm
                      and --confirm-memgraph off localhost
  --verify            check every Memgraph node has its Postgres row; exits 1
                      if any are missing

Reads GRAPH_DB_* and DATABASE_URL from the environment.`;

type Mode = 'dry-run' | 'apply' | 'verify' | 'help';
type Db = NodePgDatabase<typeof schema>;
type Props = Record<string, unknown>;

/** One Memgraph node type and the Postgres table its rows go to. */
interface CopySpec {
  label: string;
  table: PgTable;
  cypher: string;
  toRow: (record: { get(key: string): unknown }) => Record<string, unknown> | null;
}

function str(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : String(value);
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (neo4j.isInt(value as object)) return (value as { toNumber(): number }).toNumber();
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v) => v !== null && v !== undefined).map(String) : [];
}

function vector(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 1536) return null;
  const numbers = value.map((v) => num(v));
  return numbers.every((v): v is number => v !== null) ? numbers : null;
}

function json(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Props;
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Props) : {};
  } catch {
    return {};
  }
}

const date = (value: unknown, fallback = new Date()): Date => legacyDate(value) ?? fallback;
const props = (record: { get(key: string): unknown }, key = 'n'): Props =>
  (record.get(key) as Props | null) ?? {};

/** Parents before children, so foreign keys hold. */
export const COPY_SPECS: CopySpec[] = [
  {
    label: 'HubDocument',
    table: hubDocuments,
    cypher: 'MATCH (n:HubDocument) RETURN properties(n) AS n',
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id) || !str(n.organizationId) || !str(n.ownerId)) return null;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        ownerId: String(n.ownerId),
        ownerName: str(n.ownerName) ?? 'You',
        name: str(n.name) ?? 'Untitled',
        mediaType: str(n.mediaType) ?? 'application/octet-stream',
        size: num(n.size) ?? 0,
        access: n.access === 'workspace' ? 'workspace' : 'private',
        availableToAi: n.availableToAi !== false,
        status: ['processing', 'ready', 'failed', 'deleting'].includes(String(n.status))
          ? String(n.status)
          : 'failed',
        origin: n.origin === 'chat' ? 'chat' : 'hub',
        error: str(n.error),
        warning: str(n.warning),
        storageUrl: str(n.storageUrl),
        lease: str(n.lease),
        leaseUntil: num(n.leaseUntil),
        createdAt: date(n.createdAt),
        updatedAt: date(n.updatedAt ?? n.createdAt),
      };
    },
  },
  {
    label: 'HubDocumentSection',
    table: hubDocumentSections,
    cypher:
      'MATCH (d:HubDocument)-[:HAS_DOCUMENT_SECTION]->(n:HubDocumentSection) RETURN properties(n) AS n, d.id AS documentId',
    toRow: (record) => {
      const n = props(record);
      const documentId = str(record.get('documentId'));
      if (!str(n.id) || !documentId) return null;
      return {
        id: String(n.id),
        documentId,
        index: num(n.index) ?? 0,
        label: str(n.label) ?? '',
        content: str(n.content) ?? '',
        embedding: vector(n.embedding),
      };
    },
  },
  {
    label: 'DocumentChatContext',
    table: documentChatContexts,
    cypher: 'MATCH (n:DocumentChatContext) RETURN properties(n) AS n',
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id)) return null;
      return {
        id: String(n.id),
        selectedIds: strings(n.selectedIds),
        excludedIds: strings(n.excludedIds),
        automatic: n.automatic !== false,
      };
    },
  },
  {
    label: 'CompanyBrainSource',
    table: companyBrainSources,
    cypher: 'MATCH (n:CompanyBrainSource) RETURN properties(n) AS n',
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id) || !str(n.organizationId)) return null;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        createdBy: str(n.createdBy) ?? 'unknown',
        title: str(n.title) ?? 'Untitled',
        sourceType: str(n.sourceType) ?? 'notes',
        sourceRef: str(n.sourceRef),
        meetingId: str(n.meetingId),
        tags: strings(n.tags),
        status: n.status === 'removed' ? 'removed' : 'ready',
        content: str(n.content),
        contentHash: str(n.contentHash) ?? '',
        characterCount: num(n.characterCount) ?? 0,
        chunkCount: num(n.chunkCount) ?? 0,
        version: num(n.version) ?? 1,
        removedBy: str(n.removedBy),
        removedAt: legacyDate(n.removedAt),
        createdAt: date(n.createdAt),
        updatedAt: date(n.updatedAt ?? n.createdAt),
      };
    },
  },
  {
    label: 'CompanyBrainChunk',
    table: companyBrainChunks,
    cypher:
      'MATCH (s:CompanyBrainSource)-[:HAS_CHUNK]->(n:CompanyBrainChunk) RETURN properties(n) AS n, s.id AS sourceId',
    toRow: (record) => {
      const n = props(record);
      const sourceId = str(record.get('sourceId')) ?? str(n.sourceId);
      if (!str(n.id) || !sourceId || !str(n.organizationId)) return null;
      return {
        id: String(n.id),
        sourceId,
        organizationId: String(n.organizationId),
        chunkIndex: num(n.chunkIndex) ?? 0,
        content: str(n.content) ?? '',
        embedding: vector(n.embedding),
        createdAt: date(n.createdAt),
      };
    },
  },
  {
    label: 'Decision',
    table: contextDecisions,
    cypher: `
      MATCH (n:Decision)
      OPTIONAL MATCH (maker:User)-[:MADE]->(n)
      OPTIONAL MATCH (agreed:User)-[:AGREED_WITH]->(n)
      OPTIONAL MATCH (n)-[:RELATES_TO]->(topic:Topic)
      RETURN properties(n) AS n, head(collect(DISTINCT maker.id)) AS madeBy,
        collect(DISTINCT agreed.id) AS agreedBy, collect(DISTINCT topic.id) AS topicIds`,
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id) || !str(n.organizationId) || !str(n.title)) return null;
      const confidence = num(n.confidence) ?? 0.5;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        title: String(n.title),
        description: str(n.description) ?? '',
        decisionType: str(n.decisionType) ?? 'unknown',
        confidence,
        status: str(n.status) ?? 'ACTIVE',
        memoryTier: str(n.memoryTier) ?? (confidence >= 0.6 ? 'long' : 'short'),
        sourceType: str(n.sourceType) ?? 'meeting',
        sourceId: str(n.sourceId),
        sourceQuote: str(n.sourceQuote),
        sourceSegmentId: str(n.sourceSegmentId),
        sourceStartTime: num(n.sourceStartTime),
        sourceEndTime: num(n.sourceEndTime),
        madeByUserId: str(record.get('madeBy')),
        agreedByUserIds: strings(record.get('agreedBy')),
        topicIds: strings(record.get('topicIds')),
        embedding: vector(n.embedding),
        madeAt: date(n.madeAt ?? n.createdAt),
        updatedAt: date(n.updatedAt ?? n.madeAt),
      };
    },
  },
  {
    label: 'BlockerSignal',
    table: contextBlockerSignals,
    cypher: `
      MATCH (n:BlockerSignal)
      OPTIONAL MATCH (n)-[b:BLOCKS]->(source)
      RETURN properties(n) AS n, head(collect(source.id)) AS sourceId, head(collect(b.sourceType)) AS sourceType`,
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id) || !str(n.organizationId)) return null;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        title: str(n.title) ?? 'Active blocker',
        description: str(n.description) ?? '',
        severity: str(n.severity) ?? 'medium',
        status: str(n.status) ?? 'ACTIVE',
        sourceType: str(record.get('sourceType')),
        sourceId: str(record.get('sourceId')),
        detectedBy: str(n.detectedBy),
        evidenceSnippet: str(n.evidenceSnippet),
        detectedAt: date(n.detectedAt ?? n.updatedAt),
        updatedAt: date(n.updatedAt ?? n.detectedAt),
      };
    },
  },
  {
    label: 'DecisionRequest',
    table: contextDecisionRequests,
    cypher: `
      MATCH (n:DecisionRequest)
      OPTIONAL MATCH (n)-[:RAISED_IN]->(m:Meeting)
      OPTIONAL MATCH (n)-[:REQUESTS_RESPONSE_FOR]->(d:Decision)
      OPTIONAL MATCH (u:User)-[:REQUESTED]->(n)
      RETURN properties(n) AS n, head(collect(m.id)) AS meetingId,
        head(collect(d.id)) AS decisionId, head(collect(u.id)) AS requestedBy`,
    toRow: (record) => {
      const n = props(record);
      if (!str(n.id) || !str(n.organizationId)) return null;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        title: str(n.title) ?? 'Decision needed',
        question: str(n.question ?? n.description) ?? '',
        status: str(n.status) ?? 'OPEN',
        sourceMeetingId: str(record.get('meetingId')),
        sourceDecisionId: str(record.get('decisionId')),
        requestedByUserId: str(record.get('requestedBy')),
        requestedByName: str(n.requestedByName),
        requestedForUserId: str(n.requestedForUserId),
        requestedForProfile: str(n.requestedForProfile),
        requestedAt: date(n.requestedAt ?? n.updatedAt),
        updatedAt: date(n.updatedAt ?? n.requestedAt),
      };
    },
  },
  {
    label: 'Outcome',
    table: contextSuggestionOutcomes,
    cypher: `
      MATCH (n:Outcome)
      OPTIONAL MATCH (u:User)-[:REVIEWED]->(n)
      OPTIONAL MATCH (n)-[:ORIGINATED_FROM]->(m:Meeting)
      RETURN properties(n) AS n, head(collect(u.id)) AS userId, head(collect(m.id)) AS meetingId`,
    toRow: (record) => {
      const n = props(record);
      const userId = str(record.get('userId'));
      if (!str(n.id) || !str(n.organizationId) || !str(n.suggestionId) || !str(n.action) || !userId)
        return null;
      return {
        id: String(n.id),
        organizationId: String(n.organizationId),
        userId,
        suggestionId: String(n.suggestionId),
        suggestionType: str(n.suggestionType),
        suggestionTitle: str(n.suggestionTitle),
        action: String(n.action),
        ruleId: str(n.ruleId),
        meetingId: str(record.get('meetingId')),
        titleModified: n.titleModified === true,
        priorityModified: n.priorityModified === true,
        dueDateModified: n.dueDateModified === true,
        assigneeModified: n.assigneeModified === true,
        createdAt: date(n.createdAt),
      };
    },
  },
  {
    label: 'OrganizationContext',
    table: organizationContexts,
    cypher: 'MATCH (n:OrganizationContext) RETURN properties(n) AS n',
    toRow: (record) => {
      const n = props(record);
      if (!str(n.organizationId)) return null;
      return {
        organizationId: String(n.organizationId),
        terminology: strings(n.terminology),
        commonTopics: strings(n.commonTopics),
        decisionFramework: str(n.decisionFramework) ?? '',
        communicationPreferences: json(n.communicationPreferences),
        teamPatterns: json(n.teamPatterns),
        priorityBias: str(n.priorityBias) ?? 'neutral',
        updatedAt: date(n.updatedAt),
      };
    },
  },
];

function rowKey(spec: CopySpec, row: Record<string, unknown>): string {
  return String(spec.table === organizationContexts ? row.organizationId : row.id);
}

async function readRows(session: GraphSessionLike, spec: CopySpec) {
  const result = await session.run(spec.cypher);
  const rows: Record<string, unknown>[] = [];
  let invalid = 0;
  for (const record of result.records) {
    const row = spec.toRow(record);
    if (row) rows.push(row);
    else invalid += 1;
  }
  return { rows, invalid };
}

async function existingKeys(db: Db, spec: CopySpec): Promise<Set<string>> {
  const key = spec.table === organizationContexts ? 'organization_id' : 'id';
  const result = await db.execute<{ key: string }>(
    sql`select ${sql.identifier(key)} as key from ${sql.identifier(getTableName(spec.table))}`,
  );
  return new Set(result.rows.map((row) => String(row.key)));
}

export interface ContextCopyReport {
  label: string;
  memgraph: number;
  invalid: number;
  alreadyPresent: number;
  inserted: number;
  missing: number;
  /** Not copied on purpose: documents deleted since the first copy, or children of a parent not in Postgres. */
  skipped: number;
}

/** Fills only the fields a partial live row left empty, so the org's copied vocabulary isn't lost. */
export async function fillOrganizationContexts(
  db: Db,
  rows: Record<string, unknown>[],
): Promise<number> {
  let filled = 0;
  for (const row of rows) {
    const result = await db.execute(sql`
      update organization_contexts set
        terminology = case when jsonb_array_length(terminology) = 0
          then ${JSON.stringify(row.terminology)}::jsonb else terminology end,
        common_topics = case when jsonb_array_length(common_topics) = 0
          then ${JSON.stringify(row.commonTopics)}::jsonb else common_topics end,
        decision_framework = case when decision_framework = ''
          then ${row.decisionFramework as string} else decision_framework end,
        communication_preferences = case when communication_preferences = '{}'::jsonb
          then ${JSON.stringify(row.communicationPreferences)}::jsonb else communication_preferences end,
        team_patterns = case when team_patterns = '{}'::jsonb
          then ${JSON.stringify(row.teamPatterns)}::jsonb else team_patterns end
      where organization_id = ${row.organizationId as string}
        and (jsonb_array_length(terminology) = 0 or jsonb_array_length(common_topics) = 0
          or decision_framework = '' or communication_preferences = '{}'::jsonb
          or team_patterns = '{}'::jsonb)
    `);
    filled += result.rowCount ?? 0;
  }
  return filled;
}

/** Copies (or, on a dry run / verify, only compares) every spec. */
export async function copyMemgraphContext(input: {
  session: GraphSessionLike;
  db: Db;
  write: boolean;
}): Promise<ContextCopyReport[]> {
  const reports: ContextCopyReport[] = [];
  /** On a dry run nothing is written, so children also count the parents it would add. */
  const addedParents = new Map<string, string[]>();
  const markers = await input.db.execute<{ label: string }>(
    sql`select label from memgraph_copy_markers`,
  );
  const copiedLabels = new Set(markers.rows.map((row) => String(row.label)));
  for (const spec of COPY_SPECS) {
    const { rows, invalid } = await readRows(input.session, spec);
    const present = await existingKeys(input.db, spec);
    let toInsert = rows.filter((row) => !present.has(rowKey(spec, row)));
    let skipped = 0;
    // Documents are hard-deleted in Postgres, so after the first finished
    // copy, a missing one was deleted by its owner and must stay deleted.
    if (spec.table === hubDocuments && copiedLabels.has(spec.label)) {
      skipped = toInsert.length;
      toInsert = [];
    }
    // Children only for a parent this run adds, or one in Postgres with none
    // yet: a deleted document's sections stay out, and a source re-imported
    // since doesn't get the old chunks mixed into its new ones.
    const parent =
      spec.table === hubDocumentSections
        ? {
            table: 'hub_documents',
            child: 'hub_document_sections',
            fk: 'document_id',
            key: 'documentId',
          }
        : spec.table === companyBrainChunks
          ? {
              table: 'company_brain_sources',
              child: 'company_brain_chunks',
              fk: 'source_id',
              key: 'sourceId',
            }
          : null;
    if (parent) {
      const childless = await input.db.execute<{ id: string }>(sql`
        select p.id from ${sql.identifier(parent.table)} p
        where not exists (
          select 1 from ${sql.identifier(parent.child)} c where c.${sql.identifier(parent.fk)} = p.id
        )
      `);
      const parents = new Set([
        ...childless.rows.map((row) => String(row.id)),
        ...(addedParents.get(parent.table) ?? []),
      ]);
      const kept = toInsert.filter((row) => parents.has(String(row[parent.key])));
      skipped += toInsert.length - kept.length;
      toInsert = kept;
    }
    let inserted = 0;
    if (input.write && spec.table === organizationContexts) {
      const existing = rows.filter((row) => present.has(rowKey(spec, row)));
      const filled = await fillOrganizationContexts(input.db, existing);
      if (filled) console.log(`OrganizationContext: filled empty fields for ${filled} org(s).`);
    }
    if (input.write) {
      for (let i = 0; i < toInsert.length; i += 100) {
        const batch = toInsert.slice(i, i + 100);
        const result = await input.db
          .insert(spec.table)
          .values(batch as never)
          .onConflictDoNothing()
          .returning();
        inserted += result.length;
      }
    }
    const tableName = getTableName(spec.table);
    if (tableName === 'hub_documents' || tableName === 'company_brain_sources') {
      // On a dry run, count the parents it would add.
      addedParents.set(tableName, input.write ? [] : toInsert.map((row) => rowKey(spec, row)));
    }
    if (input.write && spec.table === hubDocuments && inserted === toInsert.length) {
      await input.db
        .insert(memgraphCopyMarkers)
        .values({ label: spec.label })
        .onConflictDoNothing();
    }
    reports.push({
      label: spec.label,
      memgraph: rows.length,
      invalid,
      alreadyPresent: rows.length - toInsert.length,
      inserted,
      missing: input.write ? toInsert.length - inserted : toInsert.length,
      skipped,
    });
  }
  return reports;
}

function parseArgs(argv: string[]): {
  mode: Mode;
  confirmHost: string | null;
  confirmMemgraphHost: string | null;
} {
  let mode: Mode = 'dry-run';
  let confirmHost: string | null = null;
  let confirmMemgraphHost: string | null = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') mode = 'help';
    else if (arg === '--dry-run') mode = 'dry-run';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--verify') mode = 'verify';
    else if (arg.startsWith('--confirm=')) confirmHost = arg.slice('--confirm='.length);
    else if (arg.startsWith('--confirm-memgraph='))
      confirmMemgraphHost = arg.slice('--confirm-memgraph='.length);
    else throw new Error(`Unknown argument: ${arg}\n\n${USAGE}`);
  }
  return { mode, confirmHost, confirmMemgraphHost };
}

/** Runs the context copy CLI; resolves to the process exit code. */
export async function runContextCopyCli(argv: string[]): Promise<number> {
  const options = parseArgs(argv);
  if (options.mode === 'help') {
    console.log(USAGE);
    return 0;
  }

  loadEnv();
  const graphConfig = resolveGraphDbConfig((key) => process.env[key]);
  if (!graphConfig) throw new Error('Memgraph is not configured: set GRAPH_DB_URI');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');

  const target = describeCopyTarget({
    databaseUrl,
    memgraphUri: graphConfig.uri,
    nodeEnv: process.env.NODE_ENV,
  });
  console.log(
    `Mode:     ${options.mode}${options.mode === 'apply' ? ' (writes to Postgres)' : ' (read-only)'}`,
  );
  console.log(`NODE_ENV: ${target.nodeEnv}`);
  console.log(
    `Postgres: host=${target.postgresHost} port=${target.postgresPort} database=${target.postgresDatabase}`,
  );
  console.log(`Memgraph: host=${target.memgraphHost}`);
  if (options.mode === 'apply') {
    const refusal =
      applyRefusal(target, options.confirmHost) ??
      memgraphRefusal(target, options.confirmMemgraphHost);
    if (refusal) {
      console.error(refusal);
      return USAGE_EXIT_CODE;
    }
  }

  const driver = neo4j.driver(
    graphConfig.uri,
    graphDbAuthToken(graphConfig),
    graphDbDriverConfig(graphConfig),
  );
  const pool = new Pool({ ...createDatabasePoolConfig(databaseUrl), max: 2 });
  const db = drizzle(pool, { schema });
  const session = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    await driver.verifyConnectivity();
    const reports = await copyMemgraphContext({
      session,
      db,
      write: options.mode === 'apply',
    });
    console.log(JSON.stringify({ mode: options.mode, reports }, null, 2));
    if (options.mode === 'verify') {
      const missing = reports.reduce((sum, report) => sum + report.missing, 0);
      if (missing > 0) {
        console.error(`Verify failed: ${missing} Memgraph node(s) have no Postgres row.`);
        return 1;
      }
      console.log('Verify passed: every Memgraph node has its Postgres row.');
    }
    return 0;
  } finally {
    await session.close().catch(() => undefined);
    await driver.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
