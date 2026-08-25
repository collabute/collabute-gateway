import postgres from 'postgres';
import OpenAI from 'openai';
import neo4j from 'neo4j-driver';

/**
 * One-time batch migration: read all meeting_summaries from Postgres,
 * regenerate embeddings at 1536-dim, upsert into context graph Meeting nodes.
 *
 * Usage: pnpm exec tsx scripts/migrate-embeddings.ts
 *
 * Required env vars: DATABASE_URL, OPENROUTER_API_KEY, GRAPH_DB_URI.
 * GRAPH_DB_USERNAME/GRAPH_DB_PASSWORD are optional for unauthenticated local Memgraph.
 */

const DEFAULT_LOCAL_URI = 'bolt://localhost:7687';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const EMBEDDING_MODEL = 'openai/text-embedding-3-large';
const EMBEDDING_DIMENSIONS = 1536;
const BATCH_SIZE = 10;

interface SummaryRow {
  id: string;
  summary: string;
  transcription_id: string;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const openrouterApiKey = process.env.OPENROUTER_API_KEY;
  const graphUri =
    process.env.GRAPH_DB_URI ??
    (process.env.NODE_ENV === 'development' ? DEFAULT_LOCAL_URI : undefined);
  const graphUser = process.env.GRAPH_DB_USERNAME;
  const graphPass = process.env.GRAPH_DB_PASSWORD;

  if (!databaseUrl || !openrouterApiKey || !graphUri) {
    console.error('Missing required env: DATABASE_URL, OPENROUTER_API_KEY, GRAPH_DB_URI');
    process.exit(1);
  }

  const sql = postgres(databaseUrl, { max: 1 });
  const openai = new OpenAI({
    apiKey: openrouterApiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultHeaders: {
      'HTTP-Referer': 'https://collabute.ai',
      'X-Title': 'Collabute',
    },
  });
  const driver = neo4j.driver(
    graphUri,
    graphUser || graphPass ? neo4j.auth.basic(graphUser ?? '', graphPass ?? '') : undefined,
  );
  const session = driver.session();

  try {
    // 1. Fetch all summaries with their transcription → meeting link
    const summaries = await sql<SummaryRow[]>`
      SELECT ms.id, ms.summary, ms.transcription_id
      FROM meeting_summaries ms
      WHERE ms.summary IS NOT NULL AND ms.summary != ''
      ORDER BY ms.created_at ASC
    `;

    console.log(`Found ${summaries.length} summaries to migrate`);

    if (summaries.length === 0) {
      console.log('Nothing to migrate');
      return;
    }

    // 2. Get transcription → meeting mapping
    const transcriptionIds = summaries.map((s) => s.transcription_id);
    const meetings = await sql`
      SELECT t.id AS transcription_id, m.id AS meeting_id
      FROM transcriptions t
      JOIN meetings m ON m.id = t.meeting_id
      WHERE t.id = ANY(${transcriptionIds})
    `;

    const transcriptionToMeeting = new Map<string, string>();
    for (const row of meetings) {
      transcriptionToMeeting.set(row.transcription_id as string, row.meeting_id as string);
    }

    // 3. Process in batches
    let processed = 0;
    let updated = 0;
    let skipped = 0;

    for (let i = 0; i < summaries.length; i += BATCH_SIZE) {
      const batch = summaries.slice(i, i + BATCH_SIZE);
      const textsToEmbed: string[] = [];
      const batchMeetingIds: Array<string | null> = [];
      const batchSummaryIds: string[] = [];

      for (const summary of batch) {
        const meetingId = transcriptionToMeeting.get(summary.transcription_id);
        textsToEmbed.push(summary.summary);
        batchMeetingIds.push(meetingId ?? null);
        batchSummaryIds.push(summary.id);
      }

      if (textsToEmbed.length === 0) continue;

      // Generate embeddings
      const response = await openai.embeddings.create({
        model: EMBEDDING_MODEL,
        input: textsToEmbed,
        dimensions: EMBEDDING_DIMENSIONS,
      });

      // Upsert into context graph.
      for (let j = 0; j < response.data.length; j++) {
        const embedding = response.data[j].embedding;
        const meetingId = batchMeetingIds[j];
        const summaryId = batchSummaryIds[j];
        const embeddingLiteral = `[${embedding.join(',')}]`;

        // Update Postgres embedding
        await sql`
          UPDATE meeting_summaries
          SET embedding = ${embeddingLiteral}::vector,
              embedding_model = ${EMBEDDING_MODEL},
              updated_at = NOW()
          WHERE id = ${summaryId}
        `;
        updated++;

        if (!meetingId) {
          skipped++;
          continue;
        }

        await session.run(
          `
          MATCH (m:Meeting {id: $meetingId})
          SET m.embedding = $embedding,
              m.summary = $summary
          RETURN m.id
          `,
          {
            meetingId,
            embedding,
            summary: textsToEmbed[j],
          },
        );

        processed++;
      }

      console.log(
        `Updated ${updated}/${summaries.length} summaries; graph upserts ${processed} (skipped: ${skipped})`,
      );

      // Rate limit: small delay between batches
      if (i + BATCH_SIZE < summaries.length) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }

    console.log(
      `Migration complete: ${updated} summaries updated, ${processed} graph upserts, ${skipped} skipped`,
    );
  } catch (error) {
    console.error('Migration failed:', error);
    process.exit(1);
  } finally {
    await session.close();
    await driver.close();
    await sql.end();
  }
}

main();
