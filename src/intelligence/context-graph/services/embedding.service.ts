import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import OpenAI from 'openai';
import crypto from 'crypto';
import { PostHog } from 'posthog-node';
import { EMBEDDING_MODEL } from '@/intelligence/ai/model-constants';
import { createOpenRouterClient } from '@/intelligence/ai/openrouter-provider';

const EMBEDDING_DIMENSIONS = 1536;
const MAX_BATCH_SIZE = 20;
const CACHE_PREFIX = 'emb:';
/** Cached vectors derive from customer content, so Redis must not hold them indefinitely. */
const EMBEDDING_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

/** Per-call options for embedBatch. Defaults keep the original behaviour. */
export interface EmbedBatchOptions {
  /** Aborts the provider request, e.g. when the caller's time budget ran out. */
  signal?: AbortSignal;
  /** Provider retries; the client's default (2) when unset. */
  maxRetries?: number;
  /** How long new embeddings stay in Redis; 0 skips caching them. Default 30 days. */
  cacheTtlSeconds?: number;
}

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);
  private readonly client: OpenAI | null;
  private readonly posthogClient: PostHog | null;

  constructor(
    private readonly configService: ConfigService,
    private readonly redis: RedisService,
  ) {
    const apiKey = this.configService.get('OPENROUTER_API_KEY');
    this.client = apiKey ? createOpenRouterClient(apiKey) : null;
    const posthogApiKey = this.configService.get('POSTHOG_PROJECT_API_KEY') as string | undefined;
    const posthogHost =
      (this.configService.get('POSTHOG_HOST') as string | undefined) ?? 'https://us.i.posthog.com';
    this.posthogClient = posthogApiKey ? new PostHog(posthogApiKey, { host: posthogHost }) : null;

    if (!this.client) {
      this.logger.warn('OPENROUTER_API_KEY not configured - embedding service disabled');
    }
  }

  isAvailable(): boolean {
    return this.client !== null;
  }

  /** Generate embeddings for multiple texts with caching */
  async embedBatch(texts: string[], options: EmbedBatchOptions = {}): Promise<number[][]> {
    if (!this.client) {
      throw new Error('Embedding service not configured');
    }

    if (texts.length === 0) return [];
    if (texts.length > MAX_BATCH_SIZE) {
      throw new Error(`Batch size ${texts.length} exceeds max ${MAX_BATCH_SIZE}`);
    }

    // Check cache for all texts
    const results: (number[] | null)[] = await Promise.all(
      texts.map((text) => this.getCachedEmbedding(text)),
    );

    // Identify uncached texts
    const uncachedIndices: number[] = [];
    const uncachedTexts: string[] = [];
    for (let i = 0; i < texts.length; i++) {
      if (!results[i]) {
        uncachedIndices.push(i);
        uncachedTexts.push(texts[i]);
      }
    }

    // Generate embeddings for uncached texts
    if (uncachedTexts.length > 0) {
      try {
        const startedAt = Date.now();
        const response = await this.client.embeddings.create(
          {
            model: EMBEDDING_MODEL,
            input: uncachedTexts,
            dimensions: EMBEDDING_DIMENSIONS,
          },
          {
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
          },
        );
        this.posthogClient?.capture({
          event: 'ai_embedding_batch_completed',
          distinctId: 'system',
          properties: {
            aiSurface: 'gateway-context-graph-embedding',
            model: EMBEDDING_MODEL,
            dimensions: EMBEDDING_DIMENSIONS,
            batchSize: uncachedTexts.length,
            durationMs: Date.now() - startedAt,
          },
        });

        // Map results back and cache
        for (let i = 0; i < response.data.length; i++) {
          const embedding = response.data[i].embedding;
          const originalIndex = uncachedIndices[i];
          results[originalIndex] = embedding;

          // Same text = same embedding, so cache it unless the caller opted out.
          const ttl = options.cacheTtlSeconds ?? EMBEDDING_CACHE_TTL_SECONDS;
          if (ttl > 0) void this.cacheEmbedding(texts[originalIndex], embedding, ttl);
        }
      } catch (error) {
        // The caller gave up (its time budget ran out): not a provider failure.
        if (options.signal?.aborted) throw error;
        this.logger.error('Embedding generation failed', error);
        this.posthogClient?.capture({
          event: 'ai_embedding_batch_failed',
          distinctId: 'system',
          properties: {
            aiSurface: 'gateway-context-graph-embedding',
            model: EMBEDDING_MODEL,
            dimensions: EMBEDDING_DIMENSIONS,
            batchSize: uncachedTexts.length,
            error: error instanceof Error ? error.message : String(error),
          },
        });
        throw error;
      }
    }

    return results as number[][];
  }

  /** Generate embedding for a single text with caching */
  async embed(text: string): Promise<number[]> {
    const [result] = await this.embedBatch([text]);
    return result;
  }

  private cacheKey(text: string): string {
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    return `${CACHE_PREFIX}${EMBEDDING_MODEL}:${EMBEDDING_DIMENSIONS}:${hash}`;
  }

  private async getCachedEmbedding(text: string): Promise<number[] | null> {
    if (!this.redis.isAvailable()) return null;

    try {
      return await this.redis.getJSON<number[]>(this.cacheKey(text));
    } catch {
      return null;
    }
  }

  private async cacheEmbedding(
    text: string,
    embedding: number[],
    ttlSeconds: number,
  ): Promise<void> {
    if (!this.redis.isAvailable()) return;

    try {
      await this.redis.setJSON(this.cacheKey(text), embedding, ttlSeconds);
    } catch (error) {
      this.logger.debug('Failed to cache embedding', error);
    }
  }
}
