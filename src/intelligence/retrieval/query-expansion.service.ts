import { Injectable, Logger } from '@nestjs/common';
import crypto from 'crypto';
import OpenAI from 'openai';
import { RedisService } from '@/core/redis/redis.service';
import { ConfigService } from '@/core/config/config.service';
import { OrgContextService } from '@/intelligence/context-graph/services/org-context.service';
import { RETRIEVAL_DEFAULTS, type QueryExpansionResult } from './retrieval.types';
import { QUERY_EXPANSION_MODEL } from '@/intelligence/ai/model-constants';
import { createAiGatewayOpenAiClient } from '@/intelligence/ai/ai-gateway-provider';

const EXPANSION_CACHE_TTL_SECONDS = 120;

@Injectable()
export class QueryExpansionService {
  private readonly logger = new Logger(QueryExpansionService.name);
  private readonly client: OpenAI | null;

  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly orgContext: OrgContextService,
  ) {
    const apiKey = this.config.get('AI_GATEWAY_API_KEY');
    this.client = apiKey ? createAiGatewayOpenAiClient(apiKey) : null;
  }

  async expand(options: {
    query: string;
    organizationId: string;
    meetingId?: string;
  }): Promise<QueryExpansionResult> {
    const normalizedQuery = this.normalize(options.query);
    const cacheKey = this.getCacheKey(options.organizationId, normalizedQuery, options.meetingId);

    if (this.redis.isAvailable()) {
      const cached = await this.redis.getJSON<QueryExpansionResult>(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const orgCtx = await this.orgContext.getContext(options.organizationId);
    const terminology = orgCtx?.terminology ?? [];

    const deterministic = this.buildDeterministicExpansion(normalizedQuery, terminology);

    if (!this.client) {
      return this.cacheAndReturn(cacheKey, deterministic);
    }

    try {
      const completion = await this.withTimeout(
        this.client.chat.completions.create({
          model: QUERY_EXPANSION_MODEL,
          response_format: { type: 'json_object' },
          temperature: 0.2,
          messages: [
            {
              role: 'system',
              content:
                'You expand enterprise retrieval queries. Return strict JSON with keys: expansionTerms (string[]), entityHints (string[]). Keep terms concise and deduplicated.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                query: normalizedQuery,
                orgTerminology: terminology,
                meetingId: options.meetingId ?? null,
                maxTerms: RETRIEVAL_DEFAULTS.expansionMaxTerms,
              }),
            },
          ],
        }),
        RETRIEVAL_DEFAULTS.expansionTimeoutMs,
      );

      const raw = completion.choices[0]?.message?.content;
      if (!raw) {
        return this.cacheAndReturn(cacheKey, deterministic);
      }

      const parsed = JSON.parse(raw) as {
        expansionTerms?: unknown;
        entityHints?: unknown;
      };

      const expansionTerms = Array.isArray(parsed.expansionTerms)
        ? parsed.expansionTerms.filter((v): v is string => typeof v === 'string')
        : [];
      const entityHints = Array.isArray(parsed.entityHints)
        ? parsed.entityHints.filter((v): v is string => typeof v === 'string')
        : [];

      const mergedTerms = this.unique([
        ...deterministic.expansionTerms,
        ...expansionTerms.map((t) => this.normalize(t)).filter(Boolean),
      ]).slice(0, RETRIEVAL_DEFAULTS.expansionMaxTerms);

      const mergedHints = this.unique([
        ...deterministic.entityHints,
        ...entityHints.map((t) => t.trim()).filter(Boolean),
      ]).slice(0, RETRIEVAL_DEFAULTS.expansionMaxTerms);

      const result: QueryExpansionResult = {
        normalizedQuery,
        expansionTerms: mergedTerms,
        entityHints: mergedHints,
        usedFallback: false,
      };

      return this.cacheAndReturn(cacheKey, result);
    } catch (error) {
      this.logger.warn(`Expansion fallback used for query="${normalizedQuery}"`, error);
      return this.cacheAndReturn(cacheKey, deterministic);
    }
  }

  private buildDeterministicExpansion(
    normalizedQuery: string,
    terminology: string[],
  ): QueryExpansionResult {
    const tokens = normalizedQuery
      .split(/[^a-zA-Z0-9_-]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length > 2);

    const terminologyMatches = terminology
      .map((term) => term.trim())
      .filter((term) => term.length > 0)
      .filter((term) => {
        const lowered = term.toLowerCase();
        return tokens.some((token) => lowered.includes(token) || token.includes(lowered));
      });

    const idMatches = normalizedQuery.match(/[A-Z]{2,}-\d+/g) ?? [];

    const expansionTerms = this.unique([
      normalizedQuery,
      ...tokens,
      ...terminologyMatches,
      ...idMatches,
    ]).slice(0, RETRIEVAL_DEFAULTS.expansionMaxTerms);

    return {
      normalizedQuery,
      expansionTerms,
      entityHints: this.unique(idMatches),
      usedFallback: true,
    };
  }

  private async cacheAndReturn(
    cacheKey: string,
    payload: QueryExpansionResult,
  ): Promise<QueryExpansionResult> {
    if (this.redis.isAvailable()) {
      await this.redis.setJSON(cacheKey, payload, EXPANSION_CACHE_TTL_SECONDS);
    }
    return payload;
  }

  private getCacheKey(orgId: string, query: string, meetingId?: string): string {
    const hash = crypto
      .createHash('sha256')
      .update(`${orgId}:${meetingId ?? ''}:${query}`)
      .digest('hex')
      .slice(0, 16);
    return `retrieval:expand:${orgId}:${hash}`;
  }

  private normalize(value: string): string {
    return value.trim().replace(/\s+/g, ' ').toLowerCase();
  }

  private unique(values: string[]): string[] {
    return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Expansion timeout')), timeoutMs);
      promise
        .then((value) => {
          clearTimeout(timer);
          resolve(value);
        })
        .catch((error) => {
          clearTimeout(timer);
          reject(error);
        });
    });
  }
}
