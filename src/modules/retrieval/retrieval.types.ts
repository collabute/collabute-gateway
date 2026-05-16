import type { RequestUser } from '@/session/types';

export type RetrievalMode = 'memory_first';
export type RetrievalContextScope = 'home' | 'meeting';
export type RetrievalFallbackReason =
  | 'no_memory_items'
  | 'low_confidence'
  | 'insufficient_coverage';

export type RetrievalItemType =
  | 'meeting'
  | 'decision'
  | 'topic'
  | 'task'
  | 'outcome'
  | 'feedback'
  | 'insight';

export type RetrievalItemSource =
  | 'graph_memory'
  | 'neo4j_memory'
  | 'meeting_transcript'
  | 'task_service'
  | 'feedback_store';

export interface RetrievalThresholds {
  minScoreToAnswer: number;
  minItemsToSkipFallback: number;
}

export interface RetrievalLimits {
  memoryTopK: number;
  fallbackTopK: number;
}

export interface RetrievalSearchFilters {
  types?: RetrievalItemType[];
  since?: string;
  until?: string;
}

export interface RetrievalSearchRequest {
  query: string;
  contextScope: RetrievalContextScope;
  meetingId?: string;
  topK?: number;
  includeGraph?: boolean;
  filters?: RetrievalSearchFilters;
}

export interface RetrievalItem {
  id: string;
  type: RetrievalItemType;
  title: string;
  textSnippet?: string;
  score: number;
  source: RetrievalItemSource;
  date?: string;
  metadata?: Record<string, unknown>;
}

export interface RetrievalTrace {
  nodeId: string;
  relationPath?: string[];
  whySelected: string;
}

export interface RetrievalSearchResponse {
  mode: RetrievalMode;
  contextScope: RetrievalContextScope;
  query: string;
  memory: {
    items: RetrievalItem[];
    traces: RetrievalTrace[];
    maxScore: number;
  };
  fallback: {
    used: boolean;
    reason?: RetrievalFallbackReason;
    items: RetrievalItem[];
  };
  diagnostics: {
    expansionTerms: string[];
    latencyMs: number;
    stages: {
      scopeValidationMs: number;
      expansionMs: number;
      embeddingMs: number;
      retrievalMs: number;
      rerankMs: number;
      fallbackMs: number;
    };
  };
}

export interface RetrievalNode {
  id: string;
  type: RetrievalItemType;
  title: string;
  textSnippet?: string;
  score: number;
  source: RetrievalItemSource;
  date?: string;
  metadata?: Record<string, unknown>;
}

export interface RetrievalEdge {
  from: string;
  to: string;
  type: string;
  weight?: number;
  pathIndex?: number;
}

export interface RetrievalPath {
  nodeIds: string[];
  relationPath: string[];
  score: number;
  whySelected: string;
}

export interface MeetingConnectionsResponse {
  meeting: {
    id: string;
    title: string;
    date: string | null;
  };
  nodes: RetrievalNode[];
  edges: RetrievalEdge[];
  paths: RetrievalPath[];
  summary: {
    totalNodes: number;
    totalEdges: number;
    maxScore: number;
    generatedAt: string;
  };
}

export interface QueryExpansionResult {
  normalizedQuery: string;
  expansionTerms: string[];
  entityHints: string[];
  usedFallback: boolean;
}

export interface CandidateNode {
  id: string;
  type: RetrievalItemType;
  title: string;
  textSnippet?: string;
  source: RetrievalItemSource;
  date?: string;
  metadata?: Record<string, unknown>;
  semanticScore: number;
  relationDistance?: number;
  sourceConfidence?: number;
  relationPath?: string[];
  whySelected?: string;
}

export interface RetrievalExecutionContext {
  requestId: string;
  user: RequestUser;
  organizationId: string;
  contextScope: RetrievalContextScope;
  meetingId?: string;
}

export interface RetrievalErrorShape {
  code: string;
  message: string;
  requestId: string;
  details?: Record<string, unknown>;
}

export const RETRIEVAL_DEFAULTS = {
  minScoreToAnswer: 0.62,
  minItemsToSkipFallback: 3,
  memoryTopK: 12,
  fallbackTopK: 8,
  maxTopK: 50,
  expansionTimeoutMs: 70,
  expansionMaxTerms: 12,
  vectorTopKRaw: 40,
} as const;

export const RETRIEVAL_ERROR_CODES = {
  INVALID_RETRIEVAL_CONTRACT: 'INVALID_RETRIEVAL_CONTRACT',
  RETRIEVAL_VALIDATION_FAILED: 'RETRIEVAL_VALIDATION_FAILED',
  RETRIEVAL_SCOPE_FORBIDDEN: 'RETRIEVAL_SCOPE_FORBIDDEN',
  RETRIEVAL_MEETING_NOT_FOUND: 'RETRIEVAL_MEETING_NOT_FOUND',
  RETRIEVAL_EXPANSION_TIMEOUT: 'RETRIEVAL_EXPANSION_TIMEOUT',
  RETRIEVAL_GRAPH_QUERY_FAILED: 'RETRIEVAL_GRAPH_QUERY_FAILED',
  RETRIEVAL_NEO4J_QUERY_FAILED: 'RETRIEVAL_NEO4J_QUERY_FAILED',
  RETRIEVAL_RERANK_FAILED: 'RETRIEVAL_RERANK_FAILED',
} as const;
