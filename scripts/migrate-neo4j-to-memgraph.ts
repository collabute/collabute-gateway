import neo4j from 'neo4j-driver';
import type { Driver } from 'neo4j-driver';

const BATCH_SIZE = Number(process.env.GRAPH_MIGRATION_BATCH_SIZE ?? 500);

type NodeRef = {
  legacyElementId: string;
  labels: string[];
};

const MIGRATION_NODE_MARKER_PROPERTY = '_legacyGraphMigrationElementId';
const MIGRATION_REL_MARKER_PROPERTY = '_legacyGraphMigrationRelationshipElementId';

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) {
    console.error(`Missing required env: ${name}`);
    process.exit(1);
  }
  return value.trim();
}

function optional(name: string): string | undefined {
  const value = process.env[name];
  return value?.trim() || undefined;
}

function makeDriver(uri: string, username?: string, password?: string): Driver {
  return neo4j.driver(
    uri,
    username || password ? neo4j.auth.basic(username ?? '', password ?? '') : undefined,
  );
}

function sanitizeName(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Unsafe graph identifier: ${value}`);
  }
  return value;
}

function normalizeProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(properties)) {
    if (value == null) {
      normalized[key] = value;
    } else if (neo4j.isInt(value)) {
      normalized[key] = value.toNumber();
    } else {
      normalized[key] = value;
    }
  }

  return normalized;
}

async function fetchSourceNodes(driver: Driver): Promise<NodeRef[]> {
  const session = driver.session({ database: 'neo4j' });
  const refs: NodeRef[] = [];

  try {
    let skip = 0;
    while (true) {
      const result = await session.run(
        `
        MATCH (n)
        RETURN elementId(n) AS legacyElementId, labels(n) AS labels, properties(n) AS properties
        ORDER BY legacyElementId
        SKIP $skip
        LIMIT $limit
        `,
        { skip: neo4j.int(skip), limit: neo4j.int(BATCH_SIZE) },
      );

      if (result.records.length === 0) break;

      for (const record of result.records) {
        const legacyElementId = String(record.get('legacyElementId'));
        const labels = (record.get('labels') as string[]).map(sanitizeName);
        const properties = normalizeProperties(record.get('properties') as Record<string, unknown>);
        const labelSuffix = labels.map((label) => `:${label}`).join('');

        await writeTargetNode(labelSuffix, legacyElementId, properties);
        refs.push({ legacyElementId, labels });
      }

      skip += result.records.length;
      console.log(`Migrated ${refs.length} nodes`);
    }

    return refs;
  } finally {
    await session.close();
  }
}

let targetDriver: Driver;

async function writeTargetNode(
  labelSuffix: string,
  legacyElementId: string,
  properties: Record<string, unknown>,
): Promise<void> {
  const session = targetDriver.session();
  try {
    await session.run(
      `
      MERGE (n:LegacyGraphMigration${labelSuffix} {${MIGRATION_NODE_MARKER_PROPERTY}: $legacyElementId})
      SET n += $properties
      SET n.${MIGRATION_NODE_MARKER_PROPERTY} = $legacyElementId
      `,
      { legacyElementId, properties },
    );
  } finally {
    await session.close();
  }
}

async function migrateRelationships(sourceDriver: Driver): Promise<number> {
  const sourceSession = sourceDriver.session({ database: 'neo4j' });
  const targetSession = targetDriver.session();
  let migrated = 0;

  try {
    let skip = 0;
    while (true) {
      const result = await sourceSession.run(
        `
        MATCH ()-[r]->()
        RETURN
          elementId(r) AS legacyRelationshipElementId,
          elementId(startNode(r)) AS startLegacyElementId,
          elementId(endNode(r)) AS endLegacyElementId,
          type(r) AS type,
          properties(r) AS properties
        ORDER BY elementId(r)
        SKIP $skip
        LIMIT $limit
        `,
        { skip: neo4j.int(skip), limit: neo4j.int(BATCH_SIZE) },
      );

      if (result.records.length === 0) break;

      for (const record of result.records) {
        const type = sanitizeName(String(record.get('type')));
        await targetSession.run(
          `
          MATCH (a:LegacyGraphMigration {${MIGRATION_NODE_MARKER_PROPERTY}: $startLegacyElementId})
          MATCH (b:LegacyGraphMigration {${MIGRATION_NODE_MARKER_PROPERTY}: $endLegacyElementId})
          MERGE (a)-[r:${type} {${MIGRATION_REL_MARKER_PROPERTY}: $legacyRelationshipElementId}]->(b)
          SET r += $properties
          SET r.${MIGRATION_REL_MARKER_PROPERTY} = $legacyRelationshipElementId
          `,
          {
            legacyRelationshipElementId: String(record.get('legacyRelationshipElementId')),
            startLegacyElementId: String(record.get('startLegacyElementId')),
            endLegacyElementId: String(record.get('endLegacyElementId')),
            properties: normalizeProperties(record.get('properties') as Record<string, unknown>),
          },
        );
        migrated++;
      }

      skip += result.records.length;
      console.log(`Migrated ${migrated} relationships`);
    }

    return migrated;
  } finally {
    await sourceSession.close();
    await targetSession.close();
  }
}

async function countByLabel(driver: Driver, database?: string): Promise<Map<string, number>> {
  const session = database ? driver.session({ database }) : driver.session();
  try {
    const result = await session.run(`
      MATCH (n)
      UNWIND labels(n) AS label
      WITH label, count(*) AS count
      WHERE label <> 'LegacyGraphMigration'
      RETURN label, count
      ORDER BY label
    `);

    return new Map(
      result.records.map((record) => [
        String(record.get('label')),
        neo4j.isInt(record.get('count'))
          ? record.get('count').toNumber()
          : Number(record.get('count') ?? 0),
      ]),
    );
  } finally {
    await session.close();
  }
}

async function countByRelationshipType(
  driver: Driver,
  database?: string,
): Promise<Map<string, number>> {
  const session = database ? driver.session({ database }) : driver.session();
  try {
    const result = await session.run(`
      MATCH ()-[r]->()
      RETURN type(r) AS type, count(*) AS count
      ORDER BY type
    `);

    return new Map(
      result.records.map((record) => [
        String(record.get('type')),
        neo4j.isInt(record.get('count'))
          ? record.get('count').toNumber()
          : Number(record.get('count') ?? 0),
      ]),
    );
  } finally {
    await session.close();
  }
}

function compareCounts(
  label: string,
  source: Map<string, number>,
  target: Map<string, number>,
): boolean {
  let matches = true;
  const keys = new Set([...source.keys(), ...target.keys()]);

  for (const key of [...keys].sort()) {
    const sourceCount = source.get(key) ?? 0;
    const targetCount = target.get(key) ?? 0;
    if (sourceCount !== targetCount) {
      matches = false;
      console.error(`${label} mismatch for ${key}: source=${sourceCount} target=${targetCount}`);
    }
  }

  return matches;
}

async function removeMigrationMarkers(): Promise<void> {
  const session = targetDriver.session();
  try {
    await session.run(`
      MATCH (n:LegacyGraphMigration)
      REMOVE n:LegacyGraphMigration
      REMOVE n.${MIGRATION_NODE_MARKER_PROPERTY}
    `);
    await session.run(`
      MATCH ()-[r]->()
      WHERE r.${MIGRATION_REL_MARKER_PROPERTY} IS NOT NULL
      REMOVE r.${MIGRATION_REL_MARKER_PROPERTY}
    `);
  } finally {
    await session.close();
  }
}

async function showMemgraphVectorIndexes(): Promise<void> {
  const session = targetDriver.session();
  try {
    const result = await session.run('CALL vector_search.show_index_info() YIELD * RETURN *');
    console.log(`Memgraph vector indexes visible: ${result.records.length}`);
  } catch (error) {
    console.warn('Could not read Memgraph vector index info. Verify indexes from gateway logs.', error);
  } finally {
    await session.close();
  }
}

async function main(): Promise<void> {
  const sourceDriver = makeDriver(
    required('LEGACY_NEO4J_URI'),
    required('LEGACY_NEO4J_USERNAME'),
    required('LEGACY_NEO4J_PASSWORD'),
  );

  targetDriver = makeDriver(
    required('GRAPH_DB_URI'),
    optional('GRAPH_DB_USERNAME'),
    optional('GRAPH_DB_PASSWORD'),
  );

  try {
    await sourceDriver.verifyConnectivity();
    await targetDriver.verifyConnectivity();

    const nodeRefs = await fetchSourceNodes(sourceDriver);
    const relationshipCount = await migrateRelationships(sourceDriver);

    const sourceLabels = await countByLabel(sourceDriver, 'neo4j');
    const targetLabels = await countByLabel(targetDriver);
    const sourceRelationships = await countByRelationshipType(sourceDriver, 'neo4j');
    const targetRelationships = await countByRelationshipType(targetDriver);

    const labelsMatch = compareCounts('label count', sourceLabels, targetLabels);
    const relationshipsMatch = compareCounts(
      'relationship count',
      sourceRelationships,
      targetRelationships,
    );

    await showMemgraphVectorIndexes();

    if (labelsMatch && relationshipsMatch) {
      await removeMigrationMarkers();
      console.log(
        `Migration complete: ${nodeRefs.length} nodes and ${relationshipCount} relationships migrated`,
      );
      return;
    }

    console.error('Migration finished with count mismatches. LegacyGraphMigration markers were kept for inspection.');
    process.exit(1);
  } finally {
    await sourceDriver.close();
    await targetDriver.close();
  }
}

main().catch((error) => {
  console.error('Graph migration failed:', error);
  process.exit(1);
});
