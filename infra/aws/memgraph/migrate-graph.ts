#!/usr/bin/env bun
/**
 * Copy Memgraph data from source Bolt URI to target Bolt URI.
 *
 * Usage:
 *   SOURCE_URI=bolt://... SOURCE_USER=... SOURCE_PASSWORD=... \
 *   TARGET_URI=bolt://... TARGET_USER=... TARGET_PASSWORD=... \
 *   bun run infra/aws/memgraph/migrate-graph.ts
 *
 * For Railway PROD: enable TCP proxy on GraphDB service, then use the public proxy URL as SOURCE_URI.
 */
import neo4j, { type Driver, type Integer } from 'neo4j-driver';

const BATCH = Number(process.env.MIGRATE_BATCH ?? 500);

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env ${name}`);
  return v;
}

function connect(uri: string, user: string, password: string): Driver {
  return neo4j.driver(uri, neo4j.auth.basic(user, password));
}

function toNum(v: Integer | number): number {
  return typeof v === 'number' ? v : v.toNumber();
}

async function getLabels(driver: Driver): Promise<string[]> {
  const session = driver.session();
  try {
    const r = await session.run(
      'MATCH (n) UNWIND labels(n) AS label RETURN DISTINCT label ORDER BY label',
    );
    return r.records.map((rec) => rec.get('label') as string);
  } finally {
    await session.close();
  }
}

async function migrateNodes(source: Driver, target: Driver, label: string): Promise<number> {
  let skip = 0;
  let total = 0;

  for (;;) {
    const session = source.session();
    let rows: Record<string, unknown>[];
    try {
      const r = await session.run(
        `MATCH (n:\`${label}\`) RETURN n {.*} AS props SKIP $skip LIMIT $limit`,
        { skip: neo4j.int(skip), limit: neo4j.int(BATCH) },
      );
      rows = r.records.map((rec) => rec.get('props') as Record<string, unknown>);
    } finally {
      await session.close();
    }

    if (rows.length === 0) break;

    const ts = target.session();
    try {
      await ts.executeWrite(async (tx) => {
        for (const props of rows) {
          const id = props.id;
          if (id == null) {
            await tx.run(`CREATE (n:\`${label}\`) SET n = $props`, { props });
          } else {
            await tx.run(
              `MERGE (n:\`${label}\` {id: $id}) SET n = $props`,
              { id, props },
            );
          }
        }
      });
    } finally {
      await ts.close();
    }

    total += rows.length;
    skip += rows.length;
    process.stdout.write(`  ${label}: ${total} nodes\r`);
  }

  if (total > 0) console.log(`  ${label}: ${total} nodes`);
  return total;
}

async function migrateRelationships(source: Driver, target: Driver): Promise<number> {
  let skip = 0;
  let total = 0;

  for (;;) {
    const session = source.session();
    let batch: Array<{
      relType: string;
      relProps: Record<string, unknown>;
      startLabels: string[];
      startId: unknown;
      endLabels: string[];
      endId: unknown;
    }>;

    try {
      const r = await session.run(
        `MATCH (a)-[r]->(b)
         RETURN type(r) AS relType, properties(r) AS relProps,
                labels(a) AS startLabels, a.id AS startId,
                labels(b) AS endLabels, b.id AS endId
         SKIP $skip LIMIT $limit`,
        { skip: neo4j.int(skip), limit: neo4j.int(BATCH) },
      );
      batch = r.records.map((rec) => ({
        relType: rec.get('relType') as string,
        relProps: rec.get('relProps') as Record<string, unknown>,
        startLabels: rec.get('startLabels') as string[],
        startId: rec.get('startId'),
        endLabels: rec.get('endLabels') as string[],
        endId: rec.get('endId'),
      }));
    } finally {
      await session.close();
    }

    if (batch.length === 0) break;

    const ts = target.session();
    try {
      await ts.executeWrite(async (tx) => {
        for (const row of batch) {
          const startLabel = row.startLabels[0];
          const endLabel = row.endLabels[0];
          if (!startLabel || !endLabel || row.startId == null || row.endId == null) continue;

          await tx.run(
            `MATCH (a:\`${startLabel}\` {id: $startId}), (b:\`${endLabel}\` {id: $endId})
             MERGE (a)-[r:\`${row.relType}\`]->(b)
             SET r = $relProps`,
            {
              startId: row.startId,
              endId: row.endId,
              relProps: row.relProps,
            },
          );
        }
      });
    } finally {
      await ts.close();
    }

    total += batch.length;
    skip += batch.length;
    process.stdout.write(`  relationships: ${total}\r`);
  }

  console.log(`  relationships: ${total}`);
  return total;
}

async function main(): Promise<void> {
  const source = connect(
    env('SOURCE_URI'),
    env('SOURCE_USER'),
    env('SOURCE_PASSWORD'),
  );
  const target = connect(
    env('TARGET_URI'),
    env('TARGET_USER'),
    env('TARGET_PASSWORD'),
  );

  try {
    const srcSession = source.session();
    const srcCount = await srcSession.run('MATCH (n) RETURN count(n) AS c');
    await srcSession.close();
    console.log(`Source nodes: ${toNum(srcCount.records[0].get('c'))}`);

    const labels = await getLabels(source);
    console.log(`Labels (${labels.length}): ${labels.join(', ')}`);

    let nodeTotal = 0;
    for (const label of labels) {
      nodeTotal += await migrateNodes(source, target, label);
    }

    console.log('Migrating relationships...');
    const relTotal = await migrateRelationships(source, target);

    const tgtSession = target.session();
    const tgtCount = await tgtSession.run('MATCH (n) RETURN count(n) AS c');
    const tgtRel = await tgtSession.run('MATCH ()-[r]->() RETURN count(r) AS c');
    await tgtSession.close();

    console.log(`Done. Target: ${toNum(tgtCount.records[0].get('c'))} nodes, ${toNum(tgtRel.records[0].get('c'))} rels (copied ${nodeTotal} nodes, ${relTotal} rels)`);
  } finally {
    await source.close();
    await target.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
