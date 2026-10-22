#!/usr/bin/env -S npx tsx
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import neo4j from 'neo4j-driver';

type Command = 'visualize' | 'query' | 'help';
type Mode = 'auto' | 'direct' | 'ecs';
type GraphLayout = 'components' | 'single';

interface CliOptions {
  command: Command;
  mode: Mode;
  environment: string;
  service: string;
  cluster?: string;
  envFile?: string;
  output: string;
  open: boolean;
  format: 'table' | 'json';
  limit: number;
  relLimit: number;
  layout: GraphLayout;
  query?: string;
  params: Record<string, unknown>;
}

interface QueryResult {
  records: Record<string, unknown>[];
  source: string;
}

interface QuerySpec {
  query: string;
  params?: Record<string, unknown>;
  optional?: boolean;
}

interface VisualNode {
  id: string;
  labels: string[];
  properties: Record<string, unknown>;
}

interface VisualRelationship {
  id: string;
  type: string;
  start: string;
  end: string;
  properties: Record<string, unknown>;
}

interface VisualData {
  generatedAt: string;
  source: string;
  nodeCount: number;
  relationshipCount: number;
  labelCounts: Record<string, number>;
  relationshipCounts: Record<string, number>;
  indexes: Record<string, unknown>[];
  vectorIndexes: Record<string, unknown>[];
  nodes: VisualNode[];
  relationships: VisualRelationship[];
  layout: GraphLayout;
}

const GRAPH_DIR = '.graph';
const DEFAULT_OUTPUT = `${GRAPH_DIR}/memgraph-graph.html`;
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

const options = parseArgs(process.argv.slice(2));

if (options.command === 'help') {
  printHelp();
  process.exit(0);
}

try {
  if (options.command === 'query') {
    await runQueryCommand(options);
  } else {
    await runVisualizeCommand(options);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`graph: ${message}`);
  process.exit(1);
}

function parseArgs(rawArgs: string[]): CliOptions {
  const positional: string[] = [];
  const opts: CliOptions = {
    command: 'visualize',
    mode: 'auto',
    environment: process.env.GRAPH_ENVIRONMENT || 'PROD',
    service: process.env.GRAPH_ECS_SERVICE || 'gateway',
    cluster: process.env.GRAPH_ECS_CLUSTER,
    output: DEFAULT_OUTPUT,
    open: true,
    format: 'table',
    limit: Number(process.env.GRAPH_LIMIT || 80),
    relLimit: Number(process.env.GRAPH_REL_LIMIT || 160),
    layout: parseLayout(process.env.GRAPH_LAYOUT || 'components'),
    params: {},
  };

  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    switch (arg) {
      case 'visualize':
      case 'viz':
        opts.command = 'visualize';
        break;
      case 'query':
        opts.command = 'query';
        break;
      case 'help':
      case '--help':
      case '-h':
        opts.command = 'help';
        break;
      case '--ecs':
        opts.mode = 'ecs';
        break;
      case '--direct':
        opts.mode = 'direct';
        break;
      case '--env':
      case '--environment':
        opts.environment = requireValue(rawArgs, ++index, arg);
        break;
      case '--service':
        opts.service = requireValue(rawArgs, ++index, arg);
        break;
      case '--cluster':
        opts.cluster = requireValue(rawArgs, ++index, arg);
        break;
      case '--env-file':
        opts.envFile = requireValue(rawArgs, ++index, arg);
        break;
      case '--out':
      case '--output':
        opts.output = requireValue(rawArgs, ++index, arg);
        break;
      case '--no-open':
        opts.open = false;
        break;
      case '--json':
        opts.format = 'json';
        break;
      case '--table':
        opts.format = 'table';
        break;
      case '--limit':
        opts.limit = parsePositiveInteger(requireValue(rawArgs, ++index, arg), arg);
        break;
      case '--rel-limit':
        opts.relLimit = parsePositiveInteger(requireValue(rawArgs, ++index, arg), arg);
        break;
      case '--layout':
        opts.layout = parseLayout(requireValue(rawArgs, ++index, arg));
        break;
      case '--params':
        opts.params = parseJsonObject(requireValue(rawArgs, ++index, arg), arg);
        break;
      case '--query':
        opts.query = requireValue(rawArgs, ++index, arg);
        break;
      default:
        positional.push(arg);
        break;
    }
  }

  if (positional.length > 0) {
    opts.query = positional.join(' ');
  }

  return opts;
}

function parseLayout(value: string): GraphLayout {
  if (value === 'components' || value === 'single') {
    return value;
  }
  throw new Error('--layout must be "components" or "single"');
}

function requireValue(argsToRead: string[], index: number, flag: string): string {
  const value = argsToRead[index];
  if (!value) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

function parseJsonObject(value: string, flag: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${flag} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

async function runQueryCommand(opts: CliOptions): Promise<void> {
  const query = opts.query?.trim();
  if (!query) {
    throw new Error(`Missing Cypher query. Example: pnpm run graph:query 'MATCH (n) RETURN count(n)'`);
  }

  const result = await executeQuery(opts, query, opts.params);
  if (opts.format === 'json') {
    console.log(JSON.stringify(result.records, null, 2));
    return;
  }

  printTable(result.records);
}

async function runVisualizeCommand(opts: CliOptions): Promise<void> {
  const data = await buildVisualData(opts);
  const outputPath = resolve(process.cwd(), opts.output);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, renderHtml(data), 'utf8');

  console.log(`Graph source: ${data.source}`);
  console.log(`Nodes: ${data.nodeCount} total, ${data.nodes.length} visualized`);
  console.log(`Relationships: ${data.relationshipCount} total, ${data.relationships.length} visualized`);
  console.log(`Labels: ${Object.entries(data.labelCounts).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`);
  console.log(`Wrote ${outputPath}`);

  if (opts.open) {
    openFile(outputPath);
  }
}

async function buildVisualData(opts: CliOptions): Promise<VisualData> {
  const [nodeTotal, relationshipTotal, labels, relationshipTypes, indexes, vectorIndexes, nodes, rels] =
    await executeQueries(opts, [
      { query: 'MATCH (n) RETURN count(n) AS count' },
      { query: 'MATCH ()-[r]->() RETURN count(r) AS count' },
      {
        query:
          'MATCH (n) UNWIND labels(n) AS label RETURN label, count(n) AS count ORDER BY count DESC',
      },
      {
        query: 'MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS count ORDER BY count DESC',
      },
      { query: 'SHOW INDEX INFO', optional: true },
      { query: 'CALL vector_search.show_index_info() YIELD * RETURN *', optional: true },
      {
        query: `
        MATCH (n)
        RETURN n
        LIMIT ${opts.limit}
        `,
      },
      {
        query: `
        MATCH (a)-[r]->(b)
        RETURN a AS startNode, r AS relationship, b AS endNode
        LIMIT ${opts.relLimit}
        `,
      },
    ]);

  const visualNodes = new Map<string, VisualNode>();
  for (const record of nodes.records) {
    const node = normalizeVisualNode(record.n ?? record);
    if (node) visualNodes.set(node.id, node);
  }

  const visualRelationships: VisualRelationship[] = [];
  for (const record of rels.records) {
    const startNode = normalizeVisualNode(record.startNode);
    const endNode = normalizeVisualNode(record.endNode);
    const relationship = normalizeVisualRelationship(record.relationship);
    if (startNode) visualNodes.set(startNode.id, startNode);
    if (endNode) visualNodes.set(endNode.id, endNode);
    if (relationship) visualRelationships.push(relationship);
  }

  return {
    generatedAt: new Date().toISOString(),
    source: nodes.source,
    nodeCount: firstCount(nodeTotal.records),
    relationshipCount: firstCount(relationshipTotal.records),
    labelCounts: countMap(labels.records, 'label'),
    relationshipCounts: countMap(relationshipTypes.records, 'type'),
    indexes: indexes.records,
    vectorIndexes: vectorIndexes.records,
    nodes: [...visualNodes.values()],
    relationships: visualRelationships,
    layout: opts.layout,
  };
}

async function executeQuery(
  opts: CliOptions,
  query: string,
  params: Record<string, unknown> = {},
): Promise<QueryResult> {
  return (await executeQueries(opts, [{ query, params }]))[0];
}

async function executeQueries(opts: CliOptions, specs: QuerySpec[]): Promise<QueryResult[]> {
  const mode = resolveMode(opts);
  if (mode === 'ecs') {
    return runEcsQueries(opts, specs);
  }

  return Promise.all(
    specs.map(async (spec) => {
      try {
        return await runDirectQuery(opts, spec.query, spec.params ?? {});
      } catch (error) {
        if (spec.optional) {
          return { records: [], source: 'unavailable' };
        }
        throw error;
      }
    }),
  );
}

function resolveMode(opts: CliOptions): Exclude<Mode, 'auto'> {
  if (opts.mode === 'ecs' || opts.mode === 'direct') {
    return opts.mode;
  }

  loadLocalEnv(opts);
  const graphUri = process.env.GRAPH_DB_URI;
  if (graphUri) {
    return 'direct';
  }

  if (commandExists('aws') && commandExists('session-manager-plugin')) {
    return 'ecs';
  }

  return 'direct';
}

async function runDirectQuery(
  opts: CliOptions,
  query: string,
  params: Record<string, unknown>,
): Promise<QueryResult> {
  loadLocalEnv(opts);

  const uri = process.env.GRAPH_DB_URI ?? (process.env.NODE_ENV === 'development' ? 'bolt://localhost:7687' : undefined);
  if (!uri) {
    throw new Error('GRAPH_DB_URI is not set. Use --ecs to query via ECS Exec into the PROD gateway, or set GRAPH_DB_URI for direct Bolt.');
  }

  const username = process.env.GRAPH_DB_USERNAME || '';
  const password = process.env.GRAPH_DB_PASSWORD || '';
  const auth = username || password ? neo4j.auth.basic(username, password) : undefined;
  const driver = neo4j.driver(uri, auth);
  const session = driver.session();

  try {
    const result = await session.run(query, params);
    return {
      source: uri,
      records: result.records.map((record) => normalizeValue(record.toObject())) as Record<
        string,
        unknown
      >[],
    };
  } finally {
    await session.close();
    await driver.close();
  }
}

function runEcsQueries(opts: CliOptions, specs: QuerySpec[]): QueryResult[] {
  // Only PROD runs on ECS. DEV is a single EC2 host running docker compose:
  // open an SSM port forward to Memgraph and use --direct instead.
  if (!/^(prod|production)$/i.test(opts.environment)) {
    throw new Error(
      `ECS mode only supports PROD (got "${opts.environment}"). For DEV, open an SSM port forward to Memgraph and use --direct with GRAPH_DB_URI.`,
    );
  }

  const queryPayload = specs.map((spec) => ({
    query: spec.query,
    params: spec.params ?? {},
    optional: spec.optional ?? false,
  }));
  const queriesB64 = Buffer.from(JSON.stringify(queryPayload), 'utf8').toString('base64');
  const remoteScript = buildRemoteScript();
  const remoteCommand = [
    `GRAPH_QUERIES_B64=${shellQuote(queriesB64)}`,
    `pnpm exec tsx -e ${shellQuote(remoteScript)}`,
  ].join(' ');

  const cluster = opts.cluster ?? 'collabute-prod';
  const listResult = spawnSync(
    'aws',
    [
      'ecs',
      'list-tasks',
      '--cluster',
      cluster,
      '--service-name',
      opts.service,
      '--desired-status',
      'RUNNING',
      '--query',
      'taskArns[0]',
      '--output',
      'text',
    ],
    { encoding: 'utf8' },
  );
  const taskArn = listResult.stdout?.trim();
  if (listResult.status !== 0 || !taskArn || taskArn === 'None') {
    throw new Error(
      `No running ECS task for ${cluster}/${opts.service}: ${(listResult.stderr || listResult.stdout || '').trim()}`,
    );
  }

  const result = spawnSync(
    'aws',
    [
      'ecs',
      'execute-command',
      '--cluster',
      cluster,
      '--task',
      taskArn,
      '--container',
      'app',
      '--interactive',
      '--command',
      `sh -lc ${shellQuote(`cd /app && ${remoteCommand}`)}`,
    ],
    {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    },
  );

  if (result.status !== 0) {
    throw new Error(
      `ECS Exec query failed (${result.status ?? 'unknown'}): ${stripAnsi(result.stderr || result.stdout).trim()}`,
    );
  }

  const stdout = stripAnsi(result.stdout);
  const match = stdout.match(/__GRAPH_RESULT_START__\r?\n([\s\S]*?)\r?\n__GRAPH_RESULT_END__/);
  if (!match) {
    throw new Error(`Could not parse ECS Exec query result: ${stdout.trim()}`);
  }

  const payload = JSON.parse(match[1]) as
    | { graphUri?: string; records: Record<string, unknown>[] }
    | { graphUri?: string; results: { records: Record<string, unknown>[] }[] };
  const graphUri = payload.graphUri ?? 'unknown';
  const source = `${graphUri} via ecs:${cluster}:${opts.service}`;
  if ('records' in payload) {
    return [{ source, records: payload.records }];
  }
  return payload.results.map((entry) => ({
    source,
    records: entry.records,
  }));
}

function buildRemoteScript(): string {
  return `
import neo4j from "neo4j-driver";
const querySpecs = JSON.parse(Buffer.from(process.env.GRAPH_QUERIES_B64, "base64").toString("utf8"));
const auth = process.env.GRAPH_DB_USERNAME || process.env.GRAPH_DB_PASSWORD
  ? neo4j.auth.basic(process.env.GRAPH_DB_USERNAME || "", process.env.GRAPH_DB_PASSWORD || "")
  : undefined;
const driver = neo4j.driver(process.env.GRAPH_DB_URI || "bolt://localhost:7687", auth);
const session = driver.session();
const isInt = (value) => neo4j.isInt?.(value) || (value && typeof value.toNumber === "function" && typeof value.low === "number" && typeof value.high === "number");
const normalize = (value) => {
  if (value === null || value === undefined) return value;
  if (isInt(value)) {
    const number = value.toNumber();
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    if (value.labels && value.properties) {
      return { identity: normalize(value.identity), labels: value.labels, properties: normalize(value.properties) };
    }
    if (value.type && value.properties && value.startNodeElementId !== undefined) {
      return { identity: normalize(value.identity), type: value.type, start: normalize(value.start), end: normalize(value.end), properties: normalize(value.properties) };
    }
    if (typeof value.toString === "function" && value.constructor && /Date|Time|Duration/.test(value.constructor.name)) {
      return value.toString();
    }
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, normalize(nested)]));
  }
  return value;
};
try {
  const results = [];
  for (const spec of querySpecs) {
    try {
      const result = await session.run(spec.query, spec.params || {});
      results.push({ records: result.records.map((record) => normalize(record.toObject())) });
    } catch (error) {
      if (!spec.optional) throw error;
      results.push({ records: [] });
    }
  }
  console.log("__GRAPH_RESULT_START__");
  console.log(JSON.stringify({ graphUri: process.env.GRAPH_DB_URI || "bolt://localhost:7687", results }));
  console.log("__GRAPH_RESULT_END__");
} finally {
  await session.close();
  await driver.close();
}
`;
}

function loadLocalEnv(opts: CliOptions): void {
  if (opts.envFile) {
    loadEnv({ path: opts.envFile });
    return;
  }

  for (const file of ['.env.local', '.env.development', '.env']) {
    if (existsSync(file)) {
      loadEnv({ path: file });
    }
  }
}

function commandExists(command: string): boolean {
  const result = spawnSync('sh', ['-lc', `command -v ${shellQuote(command)} >/dev/null 2>&1`], {
    encoding: 'utf8',
  });
  return result.status === 0;
}

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (neo4j.isInt(value)) {
    const number = value.toNumber();
    return Number.isSafeInteger(number) ? number : value.toString();
  }
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if ('labels' in record && 'properties' in record) {
      return {
        identity: normalizeValue(record.identity),
        labels: normalizeValue(record.labels),
        properties: normalizeValue(record.properties),
      };
    }
    if ('type' in record && 'properties' in record && 'startNodeElementId' in record) {
      return {
        identity: normalizeValue(record.identity),
        type: record.type,
        start: normalizeValue(record.start),
        end: normalizeValue(record.end),
        properties: normalizeValue(record.properties),
      };
    }
    if (
      typeof record.toString === 'function' &&
      record.constructor &&
      /Date|Time|Duration/.test(record.constructor.name)
    ) {
      return record.toString();
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, nested]) => [key, normalizeValue(nested)]),
    );
  }
  return value;
}

function normalizeVisualNode(value: unknown): VisualNode | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = record.id ?? record.identity;
  if (id === undefined || id === null) return null;
  return {
    id: String(id),
    labels: Array.isArray(record.labels) ? record.labels.map(String) : [],
    properties:
      record.properties && typeof record.properties === 'object'
        ? (record.properties as Record<string, unknown>)
        : {},
  };
}

function normalizeVisualRelationship(value: unknown): VisualRelationship | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const id = record.id ?? record.identity;
  if (id === undefined || id === null || !record.type || record.start === undefined || record.end === undefined) {
    return null;
  }
  return {
    id: String(id),
    type: String(record.type),
    start: String(record.start),
    end: String(record.end),
    properties:
      record.properties && typeof record.properties === 'object'
        ? (record.properties as Record<string, unknown>)
        : {},
  };
}

function firstCount(records: Record<string, unknown>[]): number {
  const value = records[0]?.count;
  return typeof value === 'number' ? value : Number(value ?? 0);
}

function countMap(records: Record<string, unknown>[], key: string): Record<string, number> {
  return Object.fromEntries(
    records.map((record) => [
      String(record[key] ?? 'unknown'),
      typeof record.count === 'number' ? record.count : Number(record.count ?? 0),
    ]),
  );
}

function printTable(records: Record<string, unknown>[]): void {
  if (records.length === 0) {
    console.log('(no rows)');
    return;
  }

  const columns = [...new Set(records.flatMap((record) => Object.keys(record)))];
  const rows = records.map((record) =>
    columns.map((column) => formatCell(record[column]).replace(/\s+/g, ' ')),
  );
  const widths = columns.map((column, index) =>
    Math.min(
      80,
      Math.max(column.length, ...rows.map((row) => Math.min(80, row[index]?.length ?? 0))),
    ),
  );

  console.log(columns.map((column, index) => column.padEnd(widths[index])).join('  '));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of rows) {
    console.log(row.map((cell, index) => truncate(cell, widths[index]).padEnd(widths[index])).join('  '));
  }
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 3))}...`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE_PATTERN, '');
}

function openFile(filePath: string): void {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawnSync(opener, [filePath], { stdio: 'ignore' });
}

function renderHtml(data: VisualData): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Collabute Memory Graph</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #111; color: #eee; }
    body { margin: 0; display: grid; grid-template-columns: minmax(0, 1fr) 360px; min-height: 100vh; }
    main { position: relative; overflow: hidden; background: #141414; }
    aside { border-left: 1px solid #333; background: #1d1d1f; padding: 18px; overflow: auto; }
    h1 { margin: 0 0 6px; font-size: 18px; font-weight: 650; }
    h2 { margin: 22px 0 10px; font-size: 13px; color: #aaa; text-transform: uppercase; letter-spacing: .06em; }
    .meta { color: #999; font-size: 12px; line-height: 1.5; white-space: pre-line; }
    .toolbar { position: absolute; inset: 16px auto auto 16px; z-index: 2; display: flex; gap: 8px; align-items: center; }
    .zoom-controls { position: absolute; inset: auto auto 18px 18px; z-index: 2; display: flex; align-items: center; gap: 6px; padding: 6px; border: 1px solid #333; border-radius: 8px; background: rgba(25,25,25,.86); backdrop-filter: blur(10px); }
    input, select, button { padding: 9px 11px; border: 1px solid #3a3a3a; border-radius: 8px; background: #202020; color: #f4f4f4; outline: none; }
    input { width: 280px; }
    select { width: 150px; }
    button { min-width: 36px; cursor: pointer; }
    button:hover { background: #292929; border-color: #555; }
    .zoom-label { min-width: 48px; color: #aaa; font-size: 12px; text-align: center; }
    svg { width: 100%; height: 100vh; display: block; cursor: grab; touch-action: none; }
    svg.panning { cursor: grabbing; }
    svg.dense .node-label, svg.dense .edge-label { display: none; }
    .component-ring { fill: none; stroke: #363636; stroke-width: 1; stroke-dasharray: 4 7; }
    .component-label { fill: #888; font-size: 10px; pointer-events: none; text-transform: uppercase; letter-spacing: .04em; }
    .edge { stroke: #666; stroke-opacity: .55; stroke-width: 1.1; }
    .edge-label { fill: #999; font-size: 10px; pointer-events: none; }
    .node { stroke: #111; stroke-width: 1.5; cursor: pointer; }
    .node.dim, .edge.dim, .node-label.dim, .edge-label.dim { opacity: .12; }
    .node-label { fill: #eee; font-size: 11px; pointer-events: none; paint-order: stroke; stroke: #141414; stroke-width: 3px; stroke-linejoin: round; }
    .pill { display: inline-flex; align-items: center; gap: 6px; margin: 3px 4px 3px 0; padding: 4px 8px; border: 1px solid #3a3a3a; border-radius: 999px; font-size: 12px; color: #ddd; }
    .swatch { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    td { padding: 6px 0; border-bottom: 1px solid #303030; color: #ddd; }
    td:last-child { text-align: right; color: #aaa; }
    pre { white-space: pre-wrap; word-break: break-word; background: #151515; border: 1px solid #333; border-radius: 8px; padding: 10px; font-size: 11px; color: #ddd; }
    @media (max-width: 900px) { body { grid-template-columns: 1fr; } aside { border-left: 0; border-top: 1px solid #333; } svg { height: 70vh; } }
  </style>
</head>
<body>
  <main>
    <div class="toolbar">
      <input id="search" placeholder="Filter labels, titles, ids, relationship types">
      <select id="layout">
        <option value="components">Components</option>
        <option value="single">Single circle</option>
      </select>
    </div>
    <div class="zoom-controls">
      <button id="zoomOut" type="button">-</button>
      <div class="zoom-label" id="zoomLabel">100%</div>
      <button id="zoomIn" type="button">+</button>
      <button id="fitGraph" type="button">Fit</button>
    </div>
    <svg id="graph" role="img" aria-label="Memory graph visualization"></svg>
  </main>
  <aside>
    <h1>Collabute Memory Graph</h1>
    <div class="meta" id="summary"></div>
    <h2>Labels</h2>
    <div id="legend"></div>
    <h2>Relationship Types</h2>
    <table id="relationships"></table>
    <h2>Selection</h2>
    <pre id="details">Click a node.</pre>
    <h2>Indexes</h2>
    <div class="meta" id="indexes"></div>
  </aside>
  <script>
    const data = ${json};
    const colors = ["#4ea1ff", "#7bd88f", "#f9c74f", "#f9844a", "#c77dff", "#43bccd", "#ff6b6b", "#b8f2e6", "#ffd166", "#9bf6ff"];
    const labelColor = new Map(Object.keys(data.labelCounts).map((label, index) => [label, colors[index % colors.length]]));
    const svg = document.getElementById("graph");
    const details = document.getElementById("details");
    const search = document.getElementById("search");
    const layout = document.getElementById("layout");
    const zoomIn = document.getElementById("zoomIn");
    const zoomOut = document.getElementById("zoomOut");
    const fitGraph = document.getElementById("fitGraph");
    const zoomLabel = document.getElementById("zoomLabel");
    const width = () => svg.clientWidth || window.innerWidth;
    const height = () => svg.clientHeight || window.innerHeight;
    const nodeById = new Map(data.nodes.map((node) => [node.id, node]));
    let viewport = null;
    let contentBounds = { x: 0, y: 0, width: 1, height: 1 };
    let transform = { x: 0, y: 0, scale: 1 };
    let hasUserTransform = false;
    let isPanning = false;
    let lastPointer = { x: 0, y: 0 };
    layout.value = data.layout || "components";

    function titleFor(node) {
      return node.properties.title || node.properties.name || node.properties.email || node.properties.id || node.id;
    }

    function matches(node, term) {
      if (!term) return true;
      if (!node) return false;
      const haystack = JSON.stringify([node.id, node.labels, node.properties]).toLowerCase();
      return haystack.includes(term);
    }

    function svgElement(name, parent = viewport) {
      const element = document.createElementNS("http://www.w3.org/2000/svg", name);
      parent.appendChild(element);
      return element;
    }

    function applyTransform() {
      if (!viewport) return;
      viewport.setAttribute("transform", "translate(" + transform.x + " " + transform.y + ") scale(" + transform.scale + ")");
      zoomLabel.textContent = Math.round(transform.scale * 100) + "%";
      svg.classList.toggle("dense", transform.scale < 0.45);
    }

    function fitToContent() {
      const w = width();
      const h = height();
      const margin = 72;
      const scale = Math.min(
        1.4,
        Math.max(
          0.08,
          Math.min((w - margin * 2) / Math.max(1, contentBounds.width), (h - margin * 2) / Math.max(1, contentBounds.height))
        )
      );
      transform = {
        scale,
        x: (w - contentBounds.width * scale) / 2 - contentBounds.x * scale,
        y: (h - contentBounds.height * scale) / 2 - contentBounds.y * scale,
      };
      applyTransform();
    }

    function setZoom(nextScale, anchorX = width() / 2, anchorY = height() / 2) {
      const oldScale = transform.scale;
      const scale = Math.min(6, Math.max(0.06, nextScale));
      const worldX = (anchorX - transform.x) / oldScale;
      const worldY = (anchorY - transform.y) / oldScale;
      transform = {
        scale,
        x: anchorX - worldX * scale,
        y: anchorY - worldY * scale,
      };
      hasUserTransform = true;
      applyTransform();
    }

    function boundsFromPositions(positions, padding = 90) {
      const points = [...positions.values()];
      if (points.length === 0) {
        return { x: 0, y: 0, width: width(), height: height() };
      }
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      const minX = Math.min(...xs) - padding;
      const maxX = Math.max(...xs) + padding;
      const minY = Math.min(...ys) - padding;
      const maxY = Math.max(...ys) + padding;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }

    function buildComponents() {
      const adjacency = new Map(data.nodes.map((node) => [node.id, new Set()]));
      for (const rel of data.relationships) {
        if (!adjacency.has(rel.start) || !adjacency.has(rel.end)) continue;
        adjacency.get(rel.start).add(rel.end);
        adjacency.get(rel.end).add(rel.start);
      }

      const seen = new Set();
      const components = [];
      for (const node of data.nodes) {
        if (seen.has(node.id)) continue;
        const ids = [];
        const stack = [node.id];
        seen.add(node.id);
        while (stack.length > 0) {
          const id = stack.pop();
          ids.push(id);
          for (const next of adjacency.get(id) || []) {
            if (seen.has(next)) continue;
            seen.add(next);
            stack.push(next);
          }
        }
        components.push(ids.map((id) => nodeById.get(id)).filter(Boolean));
      }
      return components.sort((a, b) => b.length - a.length);
    }

    function singleCirclePositions(w, h) {
      const cx = w / 2;
      const cy = h / 2;
      const radius = Math.max(120, Math.min(w, h) * 0.38);
      const positions = new Map();
      data.nodes.forEach((node, index) => {
        const angle = (Math.PI * 2 * index) / Math.max(1, data.nodes.length) - Math.PI / 2;
        positions.set(node.id, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
      });
      return { positions, bounds: boundsFromPositions(positions) };
    }

    function componentCirclePositions(w, h) {
      const positions = new Map();
      const components = buildComponents();
      const targetWidth = Math.max(w * 2.4, 1600);
      const gap = 72;
      let cursorX = gap;
      let cursorY = gap;
      let rowHeight = 0;

      components.forEach((component) => {
        const componentSize = component.length <= 1 ? 120 : Math.min(680, Math.max(180, 120 + component.length * 11));
        if (cursorX > gap && cursorX + componentSize > targetWidth) {
          cursorX = gap;
          cursorY += rowHeight + gap;
          rowHeight = 0;
        }

        const cx = cursorX + componentSize / 2;
        const cy = cursorY + componentSize / 2;
        const componentRadius = component.length <= 1 ? 0 : Math.max(32, componentSize / 2 - 38);
        rowHeight = Math.max(rowHeight, componentSize);
        cursorX += componentSize + gap;

        if (component.length > 1) {
          const ring = svgElement("circle");
          ring.setAttribute("class", "component-ring");
          ring.setAttribute("cx", cx);
          ring.setAttribute("cy", cy);
          ring.setAttribute("r", componentRadius + 22);

          const label = svgElement("text");
          label.setAttribute("class", "component-label");
          label.setAttribute("x", cx - componentRadius);
          label.setAttribute("y", cy - componentRadius - 28);
          label.textContent = component.length + " connected nodes";
        }

        component.forEach((node, index) => {
          if (component.length === 1) {
            positions.set(node.id, { x: cx, y: cy });
            return;
          }
          const angle = (Math.PI * 2 * index) / component.length - Math.PI / 2;
          positions.set(node.id, {
            x: cx + componentRadius * Math.cos(angle),
            y: cy + componentRadius * Math.sin(angle),
          });
        });
      });
      return { positions, bounds: boundsFromPositions(positions) };
    }

    function render() {
      const term = search.value.trim().toLowerCase();
      svg.innerHTML = "";
      viewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
      svg.appendChild(viewport);
      const w = width();
      const h = height();
      const layoutResult = layout.value === "single" ? singleCirclePositions(w, h) : componentCirclePositions(w, h);
      const positions = layoutResult.positions;
      contentBounds = layoutResult.bounds;

      for (const rel of data.relationships) {
        const a = positions.get(rel.start);
        const b = positions.get(rel.end);
        if (!a || !b) continue;
        const visible = (!term || rel.type.toLowerCase().includes(term) || matches(nodeById.get(rel.start), term) || matches(nodeById.get(rel.end), term));
        const line = svgElement("line");
        line.setAttribute("class", "edge" + (visible ? "" : " dim"));
        line.setAttribute("x1", a.x); line.setAttribute("y1", a.y); line.setAttribute("x2", b.x); line.setAttribute("y2", b.y);
        const text = svgElement("text");
        text.setAttribute("class", "edge-label" + (visible ? "" : " dim"));
        text.setAttribute("x", (a.x + b.x) / 2); text.setAttribute("y", (a.y + b.y) / 2);
        text.textContent = rel.type;
      }

      for (const node of data.nodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const primaryLabel = node.labels[0] || "Node";
        const visible = matches(node, term);
        const circle = svgElement("circle");
        circle.setAttribute("class", "node" + (visible ? "" : " dim"));
        circle.setAttribute("cx", pos.x); circle.setAttribute("cy", pos.y); circle.setAttribute("r", 13);
        circle.setAttribute("fill", labelColor.get(primaryLabel) || "#999");
        circle.addEventListener("click", () => { details.textContent = JSON.stringify(node, null, 2); });
        const label = svgElement("text");
        label.setAttribute("class", "node-label" + (visible ? "" : " dim"));
        label.setAttribute("x", pos.x + 16); label.setAttribute("y", pos.y + 4);
        label.textContent = String(titleFor(node)).slice(0, 34);
      }

      if (hasUserTransform) {
        applyTransform();
      } else {
        fitToContent();
      }
    }

    document.getElementById("summary").textContent = [
      "Source: " + data.source,
      "Generated: " + data.generatedAt,
      "Total nodes: " + data.nodeCount + " / visualized: " + data.nodes.length,
      "Total relationships: " + data.relationshipCount + " / visualized: " + data.relationships.length
    ].join("\\n");

    document.getElementById("legend").innerHTML = Object.entries(data.labelCounts)
      .map(([label, count]) => '<span class="pill"><span class="swatch" style="background:' + (labelColor.get(label) || "#999") + '"></span>' + label + ' ' + count + '</span>')
      .join("");
    document.getElementById("relationships").innerHTML = Object.entries(data.relationshipCounts)
      .map(([type, count]) => '<tr><td>' + type + '</td><td>' + count + '</td></tr>')
      .join("");
    document.getElementById("indexes").textContent = data.indexes.length + " indexes, " + data.vectorIndexes.length + " vector indexes";
    search.addEventListener("input", render);
    layout.addEventListener("change", () => { hasUserTransform = false; render(); });
    zoomIn.addEventListener("click", () => setZoom(transform.scale * 1.25));
    zoomOut.addEventListener("click", () => setZoom(transform.scale / 1.25));
    fitGraph.addEventListener("click", () => { hasUserTransform = false; fitToContent(); });
    svg.addEventListener("wheel", (event) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      setZoom(transform.scale * Math.exp(-event.deltaY * 0.0012), event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });
    svg.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target.classList.contains("node")) return;
      isPanning = true;
      lastPointer = { x: event.clientX, y: event.clientY };
      svg.classList.add("panning");
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener("pointermove", (event) => {
      if (!isPanning) return;
      transform.x += event.clientX - lastPointer.x;
      transform.y += event.clientY - lastPointer.y;
      lastPointer = { x: event.clientX, y: event.clientY };
      hasUserTransform = true;
      applyTransform();
    });
    svg.addEventListener("pointerup", (event) => {
      isPanning = false;
      svg.classList.remove("panning");
      if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    });
    svg.addEventListener("pointercancel", () => {
      isPanning = false;
      svg.classList.remove("panning");
    });
    window.addEventListener("resize", () => { hasUserTransform = false; render(); });
    render();
  </script>
</body>
</html>`;
}

function printHelp(): void {
  console.log(`
Collabute graph CLI

Usage:
  pnpm run graph [--ecs] [--env PROD] [--layout components] [--limit 80] [--rel-limit 160]
  pnpm run graph:query [--ecs] [--json] 'MATCH (n) RETURN count(n)'

Defaults:
  pnpm run graph opens a local HTML snapshot at ${DEFAULT_OUTPUT}.
  Auto mode uses direct Bolt when GRAPH_DB_URI is set locally, otherwise ECS Exec into the PROD gateway task
  (needs the aws CLI and session-manager-plugin).

Examples:
  pnpm run graph --ecs
  pnpm run graph --ecs --layout components --limit 120 --no-open
  pnpm run graph --ecs --layout single --limit 120 --no-open
  pnpm run graph:query --ecs 'MATCH (n) UNWIND labels(n) AS label RETURN label, count(n) AS count'
  pnpm run graph:query --direct --env-file .env.development --json 'MATCH (n) RETURN count(n)'

ECS options (PROD only; for DEV use an SSM port forward and --direct):
  --env PROD
  --cluster collabute-prod
  --service gateway
`);
}
