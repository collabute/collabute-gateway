import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  companyBrainChunks,
  companyBrainSources,
  type CompanyBrainSource,
} from '@/database/schema/context-memory';
import { vectorParam } from '../context-sql';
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
    private readonly drizzle: DrizzleService,
    private readonly embeddingService: EmbeddingService,
  ) {}

  async ingest(input: CompanyBrainIngestionInput): Promise<CompanyBrainSourceSummary> {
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
      const [existing] = await this.drizzle.db
        .select()
        .from(companyBrainSources)
        .where(
          and(
            eq(companyBrainSources.id, sourceId),
            eq(companyBrainSources.organizationId, input.organizationId),
            eq(companyBrainSources.status, 'ready'),
            eq(companyBrainSources.contentHash, contentHash),
          ),
        )
        .limit(1);
      if (existing) return this.toSourceSummary(existing);
    }
    const chunks = this.chunk(sourceContent);
    const embeddings = await this.embedChunks(chunks);
    const now = new Date();
    const tags = [...new Set((input.tags ?? []).map((tag) => tag.trim()).filter(Boolean))].slice(
      0,
      20,
    );

    const source = await this.drizzle.db.transaction(async (tx) => {
      const [stored] = await tx
        .insert(companyBrainSources)
        .values({
          id: sourceId,
          organizationId: input.organizationId,
          createdBy: input.createdBy,
          title: input.title.trim(),
          sourceType: input.sourceType,
          sourceRef: input.sourceRef?.trim() || null,
          meetingId: input.meetingId?.trim() || null,
          tags,
          status: 'ready',
          content: sourceContent,
          contentHash,
          characterCount: sourceContent.length,
          chunkCount: chunks.length,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: companyBrainSources.id,
          set: {
            title: input.title.trim(),
            sourceType: input.sourceType,
            sourceRef: input.sourceRef?.trim() || null,
            meetingId: input.meetingId?.trim() || null,
            tags,
            status: 'ready',
            content: sourceContent,
            contentHash,
            characterCount: sourceContent.length,
            chunkCount: chunks.length,
            version: sql`${companyBrainSources.version} + 1`,
            removedBy: null,
            removedAt: null,
            updatedAt: now,
          },
          setWhere: eq(companyBrainSources.organizationId, input.organizationId),
        })
        .returning();
      if (!stored) throw new Error('Company brain ingestion did not return a source');
      await tx.delete(companyBrainChunks).where(eq(companyBrainChunks.sourceId, sourceId));
      if (chunks.length > 0) {
        await tx.insert(companyBrainChunks).values(
          chunks.map((content, chunkIndex) => ({
            id: `${sourceId}:${chunkIndex}`,
            sourceId,
            organizationId: input.organizationId,
            chunkIndex,
            content,
            embedding: embeddings[chunkIndex] ?? null,
            createdAt: now,
          })),
        );
      }
      return stored;
    });

    const summary = this.toSourceSummary(source);
    this.logger.log(
      `Stored company brain source ${summary.id} for organization ${input.organizationId} (${summary.chunkCount} chunks)`,
    );
    return summary;
  }

  async search(input: {
    organizationId: string;
    query: string;
    embedding?: number[];
    limit?: number;
  }): Promise<CompanyBrainSearchResult[]> {
    if (!input.query.trim()) return [];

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

    const readySource = and(
      eq(companyBrainChunks.organizationId, input.organizationId),
      eq(companyBrainSources.organizationId, input.organizationId),
      eq(companyBrainSources.status, 'ready'),
    );
    const columns = {
      sourceId: companyBrainSources.id,
      sourceTitle: companyBrainSources.title,
      sourceType: companyBrainSources.sourceType,
      chunkIndex: companyBrainChunks.chunkIndex,
      excerpt: companyBrainChunks.content,
    };

    if (embedding) {
      try {
        const distance = sql`${companyBrainChunks.embedding} <=> ${vectorParam(embedding)}`;
        const rows = await this.drizzle.db
          .select({ ...columns, score: sql<number>`1 - (${distance})` })
          .from(companyBrainChunks)
          .innerJoin(companyBrainSources, eq(companyBrainSources.id, companyBrainChunks.sourceId))
          .where(and(readySource, sql`${companyBrainChunks.embedding} is not null`))
          .orderBy(distance)
          .limit(limit);
        if (rows.length > 0) return rows.map((row) => this.toSearchResult(row));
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
      const matches = sql<number>`(${sql.join(
        tokens.map(
          (token) =>
            sql`(case when strpos(lower(${companyBrainChunks.content}), ${token}) > 0 then 1 else 0 end)`,
        ),
        sql` + `,
      )})`;
      const rows = await this.drizzle.db
        .select({
          ...columns,
          score: sql<number>`${matches}::float / ${tokens.length}`,
        })
        .from(companyBrainChunks)
        .innerJoin(companyBrainSources, eq(companyBrainSources.id, companyBrainChunks.sourceId))
        .where(and(readySource, sql`${matches} > 0`))
        .orderBy(
          desc(sql`${matches}`),
          desc(companyBrainSources.updatedAt),
          asc(companyBrainChunks.chunkIndex),
        )
        .limit(limit);
      return rows.map((row) => this.toSearchResult(row));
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
    | (CompanyBrainSourceSummary & {
        chunks: Array<{ index: number; content: string }>;
      })
    | null
  > {
    const offset = Math.max(input.offset ?? 0, 0);
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
    const [source] = await this.drizzle.db
      .select()
      .from(companyBrainSources)
      .where(
        and(
          eq(companyBrainSources.id, input.sourceId),
          eq(companyBrainSources.organizationId, input.organizationId),
        ),
      )
      .limit(1);
    if (!source) return null;
    const chunks = await this.drizzle.db
      .select({
        index: companyBrainChunks.chunkIndex,
        content: companyBrainChunks.content,
      })
      .from(companyBrainChunks)
      .where(eq(companyBrainChunks.sourceId, source.id))
      .orderBy(asc(companyBrainChunks.chunkIndex))
      .offset(offset)
      .limit(limit);
    return { ...this.toSourceSummary(source), chunks };
  }

  async listSources(input: {
    organizationId: string;
    status?: 'ready' | 'removed';
    limit?: number;
    offset?: number;
  }): Promise<CompanyBrainSourceSummary[]> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const rows = await this.drizzle.db
      .select()
      .from(companyBrainSources)
      .where(
        and(
          eq(companyBrainSources.organizationId, input.organizationId),
          input.status ? eq(companyBrainSources.status, input.status) : undefined,
        ),
      )
      .orderBy(desc(companyBrainSources.updatedAt))
      .offset(offset)
      .limit(limit);
    return rows.map((row) => this.toSourceSummary(row));
  }

  async removeSource(input: {
    organizationId: string;
    sourceId: string;
    removedBy: string;
  }): Promise<{ removed: boolean; sourceId: string }> {
    const now = new Date();
    const removed = await this.drizzle.db.transaction(async (tx) => {
      const rows = await tx
        .update(companyBrainSources)
        .set({
          status: 'removed',
          content: null,
          chunkCount: 0,
          removedBy: input.removedBy,
          removedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(companyBrainSources.id, input.sourceId),
            eq(companyBrainSources.organizationId, input.organizationId),
          ),
        )
        .returning({ id: companyBrainSources.id });
      if (rows.length > 0) {
        await tx.delete(companyBrainChunks).where(eq(companyBrainChunks.sourceId, input.sourceId));
      }
      return rows.length > 0;
    });
    return { removed, sourceId: input.sourceId };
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

  private toSourceSummary(source: CompanyBrainSource): CompanyBrainSourceSummary {
    return {
      id: source.id,
      title: source.title,
      sourceType: source.sourceType as CompanyBrainSourceType,
      ...(source.sourceRef ? { sourceRef: source.sourceRef } : {}),
      ...(source.meetingId ? { meetingId: source.meetingId } : {}),
      tags: source.tags ?? [],
      status: source.status === 'removed' ? 'removed' : 'ready',
      contentHash: source.contentHash,
      characterCount: source.characterCount,
      chunkCount: source.chunkCount,
      version: source.version,
      createdBy: source.createdBy,
      createdAt: source.createdAt.toISOString(),
      updatedAt: source.updatedAt.toISOString(),
    };
  }

  private toSearchResult(row: {
    sourceId: string;
    sourceTitle: string;
    sourceType: string;
    chunkIndex: number;
    excerpt: string;
    score: number;
  }): CompanyBrainSearchResult {
    return {
      sourceId: row.sourceId,
      sourceTitle: row.sourceTitle,
      sourceType: row.sourceType as CompanyBrainSourceType,
      chunkIndex: row.chunkIndex,
      excerpt: row.excerpt,
      score: Number(row.score ?? 0),
    };
  }
}
