import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { GraphDbService, graphInt, type GraphRecord } from '../graph-db.service';
import { EmbeddingService } from './embedding.service';

const CHUNK_SIZE = 4_000;
const CHUNK_OVERLAP = 400;
const MAX_EMBEDDING_BATCH = 20;

export type CompanyBrainSourceType = 'meeting_transcript' | 'document' | 'notes' | 'pasted_text';

export interface CompanyBrainIngestionInput {
  organizationId: string;
  createdBy: string;
  title: string;
  content: string;
  sourceType: CompanyBrainSourceType;
  sourceRef?: string;
  meetingId?: string;
  tags?: string[];
  idempotencyKey?: string;
  sourceId?: string;
}

export interface CompanyBrainSourceSummary {
  id: string;
  title: string;
  sourceType: CompanyBrainSourceType;
  sourceRef?: string;
  meetingId?: string;
  tags: string[];
  status: 'ready' | 'removed';
  contentHash: string;
  characterCount: number;
  chunkCount: number;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyBrainSearchResult {
  sourceId: string;
  sourceTitle: string;
  sourceType: CompanyBrainSourceType;
  chunkIndex: number;
  excerpt: string;
  score: number;
}

@Injectable()
export class CompanyBrainService {
  private readonly logger = new Logger(CompanyBrainService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly embeddingService: EmbeddingService,
  ) {}

  async ingest(input: CompanyBrainIngestionInput): Promise<CompanyBrainSourceSummary> {
    if (!this.graphDb.isAvailable()) {
      throw new Error('Company brain storage is unavailable');
    }

    const sourceContent = input.content;
    if (!sourceContent.trim()) {
      throw new Error('Company brain source content is empty');
    }

    const contentHash = createHash('sha256').update(sourceContent).digest('hex');
    const idempotencySeed =
      input.idempotencyKey?.trim() ||
      input.sourceRef?.trim() ||
      `${input.sourceType}:${contentHash}`;
    const sourceId =
      input.sourceId?.trim() ||
      `brain_${createHash('sha256')
        .update(`${input.organizationId}:${idempotencySeed}`)
        .digest('hex')
        .slice(0, 24)}`;
    if (!input.sourceId) {
      const existing = await this.graphDb.runQuery(
        `
        MATCH (source:CompanyBrainSource {id: $sourceId, organizationId: $orgId})
        WHERE source.status = 'ready' AND source.contentHash = $contentHash
        RETURN source
        LIMIT 1
        `,
        {
          sourceId,
          orgId: input.organizationId,
          contentHash,
        },
      );
      if (existing.records[0]) {
        return this.toSourceSummary(existing.records[0]);
      }
    }
    const chunks = this.chunk(sourceContent);
    const embeddings = await this.embedChunks(chunks);
    const now = new Date().toISOString();
    const tags = [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))].slice(
      0,
      20,
    );

    const result = await this.graphDb.runWriteQuery(
      `
      OPTIONAL MATCH (existing:CompanyBrainSource {id: $sourceId, organizationId: $orgId})
      WITH existing, coalesce(existing.version, 0) + 1 AS nextVersion
      MERGE (source:CompanyBrainSource {id: $sourceId, organizationId: $orgId})
      SET source.createdBy = coalesce(source.createdBy, $createdBy),
          source.title = $title,
          source.sourceType = $sourceType,
          source.sourceRef = $sourceRef,
          source.meetingId = $meetingId,
          source.tags = $tags,
          source.status = 'ready',
          source.content = $content,
          source.contentHash = $contentHash,
          source.characterCount = $characterCount,
          source.chunkCount = size($chunks),
          source.version = nextVersion,
          source.createdAt = coalesce(source.createdAt, datetime($now)),
          source.updatedAt = datetime($now)
      WITH source
      OPTIONAL MATCH (source)-[:HAS_CHUNK]->(oldChunk:CompanyBrainChunk)
      WITH source, collect(oldChunk) AS oldChunks
      FOREACH (oldChunk IN oldChunks | DETACH DELETE oldChunk)
      WITH source
      UNWIND $chunks AS item
      CREATE (chunk:CompanyBrainChunk {
        id: item.id,
        organizationId: $orgId,
        sourceId: $sourceId,
        chunkIndex: item.chunkIndex,
        content: item.content,
        embedding: item.embedding,
        createdAt: datetime($now)
      })
      CREATE (source)-[:HAS_CHUNK]->(chunk)
      RETURN source
      `,
      {
        sourceId,
        orgId: input.organizationId,
        createdBy: input.createdBy,
        title: input.title.trim(),
        sourceType: input.sourceType,
        sourceRef: input.sourceRef?.trim() || null,
        meetingId: input.meetingId?.trim() || null,
        tags,
        contentHash,
        content: sourceContent,
        characterCount: sourceContent.length,
        now,
        chunks: chunks.map((content, chunkIndex) => ({
          id: `${sourceId}:${chunkIndex}`,
          chunkIndex,
          content,
          embedding: embeddings[chunkIndex] ?? null,
        })),
      },
    );

    const record = result.records[0];
    if (!record) throw new Error('Company brain ingestion did not return a source');
    const source = this.toSourceSummary(record);
    this.logger.log(
      `Stored company brain source ${source.id} for organization ${input.organizationId} (${source.chunkCount} chunks)`,
    );
    return source;
  }

  async search(input: {
    organizationId: string;
    query: string;
    embedding?: number[];
    limit?: number;
  }): Promise<CompanyBrainSearchResult[]> {
    if (!this.graphDb.isAvailable() || !input.query.trim()) return [];

    const limit = Math.min(Math.max(input.limit ?? 8, 1), 20);
    let embedding = input.embedding;
    if (!embedding && this.embeddingService.isAvailable()) {
      try {
        embedding = await this.embeddingService.embed(input.query.trim());
      } catch (error) {
        this.logger.warn(
          `Company brain embedding search unavailable; falling back to lexical search: ${String(error)}`,
        );
      }
    }

    if (embedding) {
      try {
        const result = await this.graphDb.runQuery(
          `
          CALL vector_search.search('company_brain_chunk_embedding', $candidateLimit, $embedding)
          YIELD node AS chunk, similarity AS score
          MATCH (source:CompanyBrainSource)-[:HAS_CHUNK]->(chunk)
          WHERE source.organizationId = $orgId
            AND chunk.organizationId = $orgId
            AND source.status = 'ready'
          RETURN source, chunk, score
          ORDER BY score DESC
          LIMIT $limit
          `,
          {
            orgId: input.organizationId,
            embedding,
            candidateLimit: graphInt(Math.min(limit * 5, 100)),
            limit: graphInt(limit),
          },
        );
        if (result.records.length > 0) {
          return result.records.map((record) => this.toSearchResult(record));
        }
      } catch (error) {
        this.logger.warn(
          `Company brain vector search unavailable; falling back to lexical search: ${String(error)}`,
        );
      }
    }

    const tokens =
      input.query
        .toLowerCase()
        .match(/[\p{L}\p{N}][\p{L}\p{N}_-]{2,}/gu)
        ?.slice(0, 12) ?? [];
    if (tokens.length === 0) return [];

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (source:CompanyBrainSource)-[:HAS_CHUNK]->(chunk:CompanyBrainChunk)
        WHERE source.organizationId = $orgId
          AND chunk.organizationId = $orgId
          AND source.status = 'ready'
        WITH source, chunk,
             size([token IN $tokens WHERE toLower(chunk.content) CONTAINS token]) AS matches
        WHERE matches > 0
        RETURN source, chunk, toFloat(matches) / size($tokens) AS score
        ORDER BY score DESC, source.updatedAt DESC, chunk.chunkIndex ASC
        LIMIT $limit
        `,
        {
          orgId: input.organizationId,
          tokens,
          limit: graphInt(limit),
        },
      );
      return result.records.map((record) => this.toSearchResult(record));
    } catch (error) {
      this.logger.warn(`Company brain lexical search unavailable: ${String(error)}`);
      return [];
    }
  }

  async getSource(input: {
    organizationId: string;
    sourceId: string;
    offset?: number;
    limit?: number;
  }): Promise<
    (CompanyBrainSourceSummary & { chunks: Array<{ index: number; content: string }> }) | null
  > {
    if (!this.graphDb.isAvailable()) return null;
    const offset = Math.max(input.offset ?? 0, 0);
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
    const result = await this.graphDb.runQuery(
      `
      MATCH (source:CompanyBrainSource {id: $sourceId, organizationId: $orgId})
      OPTIONAL MATCH (source)-[:HAS_CHUNK]->(chunk:CompanyBrainChunk)
      WITH source, chunk
      ORDER BY chunk.chunkIndex ASC
      WITH source, collect(chunk)[$offset..$end] AS chunks
      RETURN source, chunks
      `,
      {
        sourceId: input.sourceId,
        orgId: input.organizationId,
        offset: graphInt(offset),
        end: graphInt(offset + limit),
      },
    );
    const record = result.records[0];
    if (!record) return null;
    const source = this.toSourceSummary(record);
    const chunks =
      (record.get('chunks') as Array<{ properties?: Record<string, unknown> }> | null) ?? [];
    return {
      ...source,
      chunks: chunks.filter(Boolean).map((chunk) => ({
        index: Number(chunk.properties?.chunkIndex ?? 0),
        content: String(chunk.properties?.content ?? ''),
      })),
    };
  }

  async listSources(input: {
    organizationId: string;
    status?: 'ready' | 'removed';
    limit?: number;
    offset?: number;
  }): Promise<CompanyBrainSourceSummary[]> {
    if (!this.graphDb.isAvailable()) return [];
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const result = await this.graphDb.runQuery(
      `
      MATCH (source:CompanyBrainSource {organizationId: $orgId})
      WHERE $status IS NULL OR source.status = $status
      RETURN source
      ORDER BY source.updatedAt DESC
      SKIP $offset
      LIMIT $limit
      `,
      {
        orgId: input.organizationId,
        status: input.status ?? null,
        offset: graphInt(offset),
        limit: graphInt(limit),
      },
    );
    return result.records.map((record) => this.toSourceSummary(record));
  }

  async removeSource(input: {
    organizationId: string;
    sourceId: string;
    removedBy: string;
  }): Promise<{ removed: boolean; sourceId: string }> {
    if (!this.graphDb.isAvailable()) {
      throw new Error('Company brain storage is unavailable');
    }
    const result = await this.graphDb.runWriteQuery(
      `
      MATCH (source:CompanyBrainSource {id: $sourceId, organizationId: $orgId})
      OPTIONAL MATCH (source)-[:HAS_CHUNK]->(chunk:CompanyBrainChunk)
      WITH source, collect(chunk) AS chunks
      FOREACH (chunk IN chunks | DETACH DELETE chunk)
      SET source.status = 'removed',
          source.content = null,
          source.chunkCount = 0,
          source.removedBy = $removedBy,
          source.removedAt = datetime($now),
          source.updatedAt = datetime($now)
      RETURN source.id AS sourceId
      `,
      {
        sourceId: input.sourceId,
        orgId: input.organizationId,
        removedBy: input.removedBy,
        now: new Date().toISOString(),
      },
    );
    return { removed: result.records.length > 0, sourceId: input.sourceId };
  }

  private async embedChunks(chunks: string[]): Promise<Array<number[] | null>> {
    if (!this.embeddingService.isAvailable()) return chunks.map(() => null);
    try {
      const embeddings: number[][] = [];
      for (let index = 0; index < chunks.length; index += MAX_EMBEDDING_BATCH) {
        embeddings.push(
          ...(await this.embeddingService.embedBatch(
            chunks.slice(index, index + MAX_EMBEDDING_BATCH),
          )),
        );
      }
      return embeddings;
    } catch (error) {
      this.logger.warn(
        `Company brain embeddings unavailable; storing source for lexical retrieval: ${String(error)}`,
      );
      return chunks.map(() => null);
    }
  }

  private chunk(content: string): string[] {
    if (content.length <= CHUNK_SIZE) return [content];
    const chunks: string[] = [];
    let start = 0;
    while (start < content.length) {
      let end = Math.min(start + CHUNK_SIZE, content.length);
      if (end < content.length) {
        const boundary = Math.max(
          content.lastIndexOf('\n\n', end),
          content.lastIndexOf('\n', end),
          content.lastIndexOf('. ', end),
        );
        if (boundary > start + CHUNK_SIZE / 2) end = boundary + 1;
      }
      chunks.push(content.slice(start, end).trim());
      if (end >= content.length) break;
      start = Math.max(end - CHUNK_OVERLAP, start + 1);
    }
    return chunks.filter(Boolean);
  }

  private toSourceSummary(record: GraphRecord): CompanyBrainSourceSummary {
    const node = record.get('source') as { properties: Record<string, unknown> };
    const source = node.properties;
    return {
      id: String(source.id),
      title: String(source.title),
      sourceType: source.sourceType as CompanyBrainSourceType,
      ...(source.sourceRef ? { sourceRef: String(source.sourceRef) } : {}),
      ...(source.meetingId ? { meetingId: String(source.meetingId) } : {}),
      tags: Array.isArray(source.tags) ? source.tags.map(String) : [],
      status: source.status === 'removed' ? 'removed' : 'ready',
      contentHash: String(source.contentHash),
      characterCount: Number(source.characterCount ?? 0),
      chunkCount: Number(source.chunkCount ?? 0),
      version: Number(source.version ?? 1),
      createdBy: String(source.createdBy),
      createdAt: String(source.createdAt),
      updatedAt: String(source.updatedAt),
    };
  }

  private toSearchResult(record: GraphRecord): CompanyBrainSearchResult {
    const source = (record.get('source') as { properties: Record<string, unknown> }).properties;
    const chunk = (record.get('chunk') as { properties: Record<string, unknown> }).properties;
    return {
      sourceId: String(source.id),
      sourceTitle: String(source.title),
      sourceType: source.sourceType as CompanyBrainSourceType,
      chunkIndex: Number(chunk.chunkIndex ?? 0),
      excerpt: String(chunk.content ?? ''),
      score: Number(record.get('score') ?? 0),
    };
  }
}
