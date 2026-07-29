import { Injectable } from '@nestjs/common';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import type { RequestUser } from '@/identity/session/types';
import {
  RETRIEVAL_DEFAULTS,
  type MeetingConnectionsResponse,
  type RetrievalSearchRequest,
  type RetrievalSearchResponse,
} from './retrieval.types';
import { QueryExpansionService } from './query-expansion.service';
import { GraphRetrieverService } from './graph-retriever.service';
import { RerankerService } from './reranker.service';
import { RetrievalMetricsService } from './retrieval.metrics';
import { AuthScopeService } from './auth-scope.service';

@Injectable()
export class RetrievalService {
  constructor(
    private readonly expansion: QueryExpansionService,
    private readonly retriever: GraphRetrieverService,
    private readonly reranker: RerankerService,
    private readonly metrics: RetrievalMetricsService,
    private readonly embedding: EmbeddingService,
    private readonly authScope: AuthScopeService,
    private readonly graphDb: GraphDbService,
  ) {}

  async search(options: {
    requestId: string;
    user: RequestUser;
    organizationId: string;
    request: RetrievalSearchRequest;
  }): Promise<RetrievalSearchResponse> {
    const { requestId, user, organizationId, request } = options;
    const startedAt = Date.now();

    const stages = {
      scopeValidationMs: 0,
      expansionMs: 0,
      embeddingMs: 0,
      retrievalMs: 0,
      rerankMs: 0,
      fallbackMs: 0,
    };

    const scopeStart = Date.now();
    if (request.contextScope === 'meeting') {
      await this.authScope.assertMeetingScope({
        meetingId: request.meetingId,
        organizationId,
        user,
        requestId,
      });
    }
    stages.scopeValidationMs = Date.now() - scopeStart;

    const expansionStart = Date.now();
    const expanded = await this.expansion.expand({
      query: request.query,
      organizationId,
      meetingId: request.meetingId,
    });
    stages.expansionMs = Date.now() - expansionStart;

    const embeddingStart = Date.now();
    const embedding = this.embedding.isAvailable()
      ? await this.embedding.embed(expanded.normalizedQuery)
      : undefined;
    stages.embeddingMs = Date.now() - embeddingStart;

    const topK = request.topK ?? RETRIEVAL_DEFAULTS.memoryTopK;

    const retrievalStart = Date.now();
    const accessibleMeetingIds = await this.authScope.listAccessibleMeetingIds(
      user,
      organizationId,
    );
    const candidates = await this.retriever.retrieveCandidates({
      organizationId,
      userId: user.id,
      contextScope: request.contextScope,
      meetingId: request.meetingId,
      embedding,
      topKRaw: RETRIEVAL_DEFAULTS.vectorTopKRaw,
      query: expanded.normalizedQuery,
      filters: request.filters,
      accessibleMeetingIds,
    });
    stages.retrievalMs = Date.now() - retrievalStart;

    const rerankStart = Date.now();
    const reranked = this.reranker.rank(candidates);
    stages.rerankMs = Date.now() - rerankStart;

    const memoryItems = reranked.slice(0, topK).map((candidate) => ({
      id: candidate.id,
      type: candidate.type,
      title: candidate.title,
      textSnippet: candidate.textSnippet,
      score:
        typeof candidate.metadata?.rerankedScore === 'number'
          ? candidate.metadata.rerankedScore
          : candidate.semanticScore,
      source: candidate.source,
      date: candidate.date,
      metadata: candidate.metadata,
    }));

    const maxScore =
      memoryItems.length > 0 ? Math.max(...memoryItems.map((item) => item.score)) : 0;

    let fallbackUsed = false;
    let fallbackReason: RetrievalSearchResponse['fallback']['reason'];
    let fallbackItems: RetrievalSearchResponse['fallback']['items'] = [];

    const fallbackStart = Date.now();
    if (
      memoryItems.length === 0 ||
      maxScore < RETRIEVAL_DEFAULTS.minScoreToAnswer ||
      memoryItems.length < RETRIEVAL_DEFAULTS.minItemsToSkipFallback
    ) {
      fallbackUsed = true;
      fallbackReason =
        memoryItems.length === 0
          ? 'no_memory_items'
          : maxScore < RETRIEVAL_DEFAULTS.minScoreToAnswer
            ? 'low_confidence'
            : 'insufficient_coverage';

      const fallbackCandidates = await this.retriever.retrieveFallbackCandidates({
        organizationId,
        userId: user.id,
        query: expanded.expansionTerms.join(' '),
        limit: RETRIEVAL_DEFAULTS.fallbackTopK,
        filters: request.filters,
        accessibleMeetingIds,
      });

      fallbackItems = this.reranker
        .rank(fallbackCandidates)
        .slice(0, RETRIEVAL_DEFAULTS.fallbackTopK)
        .map((candidate) => ({
          id: candidate.id,
          type: candidate.type,
          title: candidate.title,
          textSnippet: candidate.textSnippet,
          score:
            typeof candidate.metadata?.rerankedScore === 'number'
              ? candidate.metadata.rerankedScore
              : candidate.semanticScore,
          source: candidate.source,
          date: candidate.date,
          metadata: candidate.metadata,
        }));
    }
    stages.fallbackMs = Date.now() - fallbackStart;

    const traces = reranked.slice(0, topK).map((candidate) => ({
      nodeId: candidate.id,
      relationPath: candidate.relationPath,
      whySelected:
        candidate.whySelected ||
        `semantic=${candidate.semanticScore.toFixed(2)} relationDistance=${candidate.relationDistance ?? 2}`,
    }));

    const response: RetrievalSearchResponse = {
      mode: 'memory_first',
      contextScope: request.contextScope,
      query: request.query,
      memory: {
        items: memoryItems,
        traces,
        maxScore,
      },
      fallback: {
        used: fallbackUsed,
        reason: fallbackReason,
        items: fallbackItems,
      },
      diagnostics: {
        expansionTerms: expanded.expansionTerms,
        latencyMs: Date.now() - startedAt,
        stages,
      },
    };

    this.metrics.logRequestMetrics({
      requestId,
      organizationId,
      userId: user.id,
      contextScope: request.contextScope,
      meetingId: request.meetingId,
      resultCount: response.memory.items.length,
      fallbackUsed: response.fallback.used,
      latencyMs: response.diagnostics.latencyMs,
      stages,
    });

    return response;
  }

  async getMeetingConnections(options: {
    requestId: string;
    user: RequestUser;
    organizationId: string;
    meetingId: string;
    limit?: number;
  }): Promise<MeetingConnectionsResponse | null> {
    await this.authScope.assertMeetingScope({
      meetingId: options.meetingId,
      organizationId: options.organizationId,
      user: options.user,
      requestId: options.requestId,
    });

    if (!this.graphDb.isAvailable()) {
      const meeting = await this.authScope.getMeetingBasicsForConnections(
        options.meetingId,
        options.organizationId,
      );

      if (!meeting) {
        return null;
      }

      return {
        meeting,
        nodes: [],
        edges: [],
        paths: [],
        summary: {
          totalNodes: 0,
          totalEdges: 0,
          maxScore: 0,
          generatedAt: new Date().toISOString(),
        },
      };
    }

    return this.retriever.getMeetingConnections({
      organizationId: options.organizationId,
      userId: options.user.id,
      meetingId: options.meetingId,
      limit: options.limit ?? RETRIEVAL_DEFAULTS.memoryTopK,
    });
  }
}
