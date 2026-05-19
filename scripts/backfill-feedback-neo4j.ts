import postgres from 'postgres';
import neo4j from 'neo4j-driver';

/**
 * One-time backfill: read feedback_items with embeddings from Postgres,
 * upsert into context graph Feedback nodes for vector search.
 *
 * Usage: bun run scripts/backfill-feedback-neo4j.ts
 *
 * Required env vars: DATABASE_URL, GRAPH_DB_URI (or legacy NEO4J_URI).
 * GRAPH_DB_USERNAME/GRAPH_DB_PASSWORD are optional for unauthenticated local Memgraph.
 */

const BATCH_SIZE = 50;

interface FeedbackRow {
  id: string;
  organization_id: string;
  source_type: string;
  title: string;
  submitted_by_email: string | null;
  embedding: unknown;
}

function parseEmbedding(value: unknown): number[] | null {
  if (value == null) return null;
  if (Array.isArray(value) && value.length === 1536) {
    return value.every((x) => typeof x === 'number') ? (value as number[]) : null;
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) && parsed.length === 1536
        ? (parsed as number[])
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const graphUri = process.env.GRAPH_DB_URI || process.env.NEO4J_URI;
  const graphUser = process.env.GRAPH_DB_USERNAME || process.env.NEO4J_USERNAME;
  const graphPass = process.env.GRAPH_DB_PASSWORD || process.env.NEO4J_PASSWORD;

  if (!databaseUrl || !graphUri) {
    console.error('Missing required env: DATABASE_URL, GRAPH_DB_URI (or legacy NEO4J_URI)');
    process.exit(1);
  }

  const sql = postgres(databaseUrl, { max: 1 });
  const driver = neo4j.driver(
    graphUri,
    graphUser || graphPass ? neo4j.auth.basic(graphUser ?? '', graphPass ?? '') : undefined,
  );
  const session = driver.session();

  try {
    const tableCheck = await sql`
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'feedback_items'
    `;
    if (tableCheck.length === 0) {
      console.log(
        'Table feedback_items does not exist. Run migrations first, or skip backfill if feedback feature is not deployed.',
      );
      return;
    }

    const rows = await sql<FeedbackRow[]>`
      SELECT id, organization_id, source_type, title, submitted_by_email,
             embedding::text AS embedding
      FROM feedback_items
      WHERE embedding IS NOT NULL
      ORDER BY created_at ASC
    `;

    console.log(`Found ${rows.length} feedback items with embeddings to backfill`);

    if (rows.length === 0) {
      console.log('Nothing to backfill');
      return;
    }

    let upserted = 0;
    let skipped = 0;

    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const batch = rows.slice(i, i + BATCH_SIZE);

      for (const row of batch) {
        const embedding = parseEmbedding(row.embedding);
        if (!embedding) {
          skipped++;
          continue;
        }

        await session.run(
          `
          MERGE (f:Feedback {id: $feedbackId})
          SET f.organizationId = $orgId,
              f.sourceType = $sourceType,
              f.title = $title,
              f.submittedByEmail = $submittedByEmail,
              f.embedding = $embedding,
              f.updatedAt = datetime()

          WITH f
          MERGE (o:Organization {id: $orgId})
          MERGE (f)-[:BELONGS_TO]->(o)

          RETURN f.id
          `,
          {
            feedbackId: row.id,
            orgId: row.organization_id,
            sourceType: row.source_type,
            title: row.title,
            submittedByEmail: row.submitted_by_email ?? null,
            embedding,
          },
        );
        upserted++;
      }

      console.log(`Backfilled ${Math.min(i + BATCH_SIZE, rows.length)}/${rows.length}`);
    }

    console.log(`Backfill complete: ${upserted} upserted, ${skipped} skipped`);
  } catch (error) {
    console.error('Backfill failed:', error);
    process.exit(1);
  } finally {
    await session.close();
    await driver.close();
    await sql.end();
  }
}

main();
