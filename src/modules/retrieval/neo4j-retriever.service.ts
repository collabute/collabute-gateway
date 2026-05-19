import { Injectable, Logger } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import { Neo4jService } from '@/context-graph/neo4j.service';
import { AuthScopeService } from './auth-scope.service';
import type {
  CandidateNode,
  MeetingConnectionsResponse,
  RetrievalContextScope,
  RetrievalItemType,
} from './retrieval.types';

@Injectable()
export class Neo4jRetrieverService {
  private readonly logger = new Logger(Neo4jRetrieverService.name);

  constructor(
    private readonly neo4jService: Neo4jService,
    private readonly authScope: AuthScopeService,
  ) {}

  async retrieveCandidates(input: {
    organizationId: string;
    userId: string;
    contextScope: RetrievalContextScope;
    meetingId?: string;
    embedding?: number[];
    topKRaw: number;
    query: string;
    filters?: {
      types?: RetrievalItemType[];
      since?: string;
      until?: string;
    };
  }): Promise<CandidateNode[]> {
    if (!this.neo4jService.isAvailable()) {
      return [];
    }

    const vectorCandidates = input.embedding?.length
      ? await this.vectorCandidates({
          organizationId: input.organizationId,
          contextScope: input.contextScope,
          userId: input.userId,
          embedding: input.embedding,
          topKRaw: input.topKRaw,
        })
      : [];

    const meetingNeighborhood =
      input.contextScope === 'meeting' && input.meetingId
        ? await this.meetingNeighborhoodCandidates(
            input.organizationId,
            input.userId,
            input.meetingId,
          )
        : [];

    const merged = this.dedupeCandidates([...vectorCandidates, ...meetingNeighborhood]);

    return this.applyCandidateFilters(merged, input.filters);
  }

  async retrieveFallbackCandidates(input: {
    organizationId: string;
    userId: string;
    query: string;
    limit: number;
    filters?: {
      types?: RetrievalItemType[];
      since?: string;
      until?: string;
    };
  }): Promise<CandidateNode[]> {
    if (!this.neo4jService.isAvailable()) {
      return [];
    }

    const fullText = await this.fullTextCandidates(input);
    const filtered = this.applyCandidateFilters(fullText, input.filters);
    return filtered.slice(0, input.limit);
  }

  async getMeetingConnections(input: {
    organizationId: string;
    userId: string;
    meetingId: string;
    limit: number;
  }): Promise<MeetingConnectionsResponse | null> {
    if (!this.neo4jService.isAvailable()) {
      return null;
    }

    const meetingResult = await this.neo4jService.runQuery(
      `
      MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
      RETURN m.id AS id,
             COALESCE(m.title, 'Untitled Meeting') AS title,
             toString(COALESCE(m.startTime, m.createdAt, m.updatedAt)) AS date
      LIMIT 1
      `,
      { meetingId: input.meetingId, orgId: input.organizationId },
    );

    if (meetingResult.records.length === 0) {
      return null;
    }

    const meeting = {
      id: String(meetingResult.records[0].get('id')),
      title: String(meetingResult.records[0].get('title')),
      date: String(meetingResult.records[0].get('date') ?? ''),
    };

    const nodeResult = await this.neo4jService.runQuery(
      `
      MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
      OPTIONAL MATCH p=(m)-[*1..2]-(n)
      WHERE n IS NOT NULL
        AND n.organizationId = $orgId
        AND (${this.authScope.buildVisibilityPredicate('n')})
        AND ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
      WITH m, n, p
      ORDER BY length(p) ASC, coalesce(n.memoryWeight, 0.0) DESC
      LIMIT $limit
      RETURN
        n.id AS id,
        labels(n)[0] AS label,
        COALESCE(n.title, n.name, n.id) AS title,
        COALESCE(n.summary, n.description, n.text, '') AS textSnippet,
        toString(COALESCE(n.madeAt, n.startTime, n.createdAt, n.updatedAt)) AS date,
        COALESCE(n.memoryWeight, 0.0) AS score,
        [rel IN relationships(p) | type(rel)] AS relationPath,
        [x IN nodes(p) | x.id] AS nodeIds
      `,
      {
        meetingId: input.meetingId,
        orgId: input.organizationId,
        userId: input.userId,
        limit: neo4j.int(input.limit),
      },
    );

    const edgeResult = await this.neo4jService.runQuery(
      `
      MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
      OPTIONAL MATCH p=(m)-[*1..2]-(n)
      WHERE n IS NOT NULL
        AND n.organizationId = $orgId
        AND (${this.authScope.buildVisibilityPredicate('n')})
      UNWIND relationships(p) AS rel
      RETURN DISTINCT
        startNode(rel).id AS from,
        endNode(rel).id AS to,
        type(rel) AS type,
        COALESCE(rel.weight, 1.0) AS weight
      LIMIT $limit
      `,
      {
        meetingId: input.meetingId,
        orgId: input.organizationId,
        userId: input.userId,
        limit: neo4j.int(input.limit * 4),
      },
    );

    const nodes = nodeResult.records.map((record) => {
      const label = String(record.get('label') ?? 'Topic');
      return {
        id: String(record.get('id')),
        type: this.labelToType(label),
        title: String(record.get('title') ?? 'Untitled'),
        textSnippet: String(record.get('textSnippet') ?? ''),
        score: Number(record.get('score') ?? 0),
        source: 'graph_memory' as const,
        date: String(record.get('date') ?? ''),
      };
    });

    const paths = nodeResult.records
      .map((record) => ({
        nodeIds: (record.get('nodeIds') as string[] | null) ?? [],
        relationPath: (record.get('relationPath') as string[] | null) ?? [],
        score: Number(record.get('score') ?? 0),
        whySelected: 'Connected to meeting neighborhood',
      }))
      .filter((p) => p.nodeIds.length > 0);

    const edges = edgeResult.records.map((record, index) => ({
      from: String(record.get('from')),
      to: String(record.get('to')),
      type: String(record.get('type')),
      weight: Number(record.get('weight') ?? 1),
      pathIndex: index,
    }));

    const maxScore = nodes.length > 0 ? Math.max(...nodes.map((n) => n.score)) : 0;

    return {
      meeting,
      nodes,
      edges,
      paths,
      summary: {
        totalNodes: nodes.length,
        totalEdges: edges.length,
        maxScore,
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async vectorCandidates(input: {
    organizationId: string;
    userId: string;
    contextScope: RetrievalContextScope;
    embedding: number[];
    topKRaw: number;
  }): Promise<CandidateNode[]> {
    try {
      const result = await this.neo4jService.runQuery(
        `
        CALL {
          ${this.neo4jService.vectorSearchClause('meeting_embedding')}
          WHERE node.organizationId = $orgId
            AND (${this.authScope.buildVisibilityPredicate('node')})
            AND ($scope <> 'home' OR COALESCE(node.memoryTier, 'short') = 'long')
          RETURN node, score, 'meeting' AS type, 'graph_memory' AS source

          UNION ALL

          ${this.neo4jService.vectorSearchClause('decision_embedding')}
          WHERE node.organizationId = $orgId
            AND (${this.authScope.buildVisibilityPredicate('node')})
            AND ($scope <> 'home' OR COALESCE(node.memoryTier, 'short') = 'long')
          RETURN node, score, 'decision' AS type, 'graph_memory' AS source

          UNION ALL

          ${this.neo4jService.vectorSearchClause('topic_embedding')}
          WHERE node.organizationId = $orgId
            AND (${this.authScope.buildVisibilityPredicate('node')})
          RETURN node, score, 'topic' AS type, 'graph_memory' AS source

          UNION ALL

          ${this.neo4jService.vectorSearchClause('feedback_embedding')}
          WHERE node.organizationId = $orgId
            AND (${this.authScope.buildVisibilityPredicate('node')})
          RETURN node, score, 'feedback' AS type, 'feedback_store' AS source
        }
        RETURN
          node.id AS id,
          type,
          source,
          COALESCE(node.title, node.name, node.id) AS title,
          COALESCE(node.summary, node.description, node.text, '') AS textSnippet,
          toString(COALESCE(node.madeAt, node.startTime, node.createdAt, node.updatedAt)) AS date,
          score,
          COALESCE(node.memoryWeight, 0.5) AS memoryWeight,
          COALESCE(node.memoryTier, 'short') AS memoryTier
        ORDER BY score DESC
        LIMIT $limit
        `,
        {
          orgId: input.organizationId,
          embedding: input.embedding,
          k: neo4j.int(Math.max(5, Math.min(20, input.topKRaw))),
          limit: neo4j.int(input.topKRaw),
          scope: input.contextScope,
          userId: input.userId,
        },
      );

      return result.records.map((record) => ({
        id: String(record.get('id')),
        type: String(record.get('type')) as RetrievalItemType,
        title: String(record.get('title') ?? 'Untitled'),
        textSnippet: String(record.get('textSnippet') ?? ''),
        source: String(record.get('source')) as CandidateNode['source'],
        date: String(record.get('date') ?? ''),
        semanticScore: Number(record.get('score') ?? 0),
        relationDistance: 2,
        sourceConfidence: String(record.get('memoryTier') ?? 'short') === 'long' ? 0.9 : 0.75,
        metadata: {
          memoryWeight: Number(record.get('memoryWeight') ?? 0.5),
          memoryTier: String(record.get('memoryTier') ?? 'short'),
        },
      }));
    } catch (error) {
      this.logger.warn('Vector candidate query failed', error);
      return [];
    }
  }

  private async meetingNeighborhoodCandidates(
    organizationId: string,
    userId: string,
    meetingId: string,
  ): Promise<CandidateNode[]> {
    try {
      const result = await this.neo4jService.runQuery(
        `
        MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
        OPTIONAL MATCH (m)-[rel]-(n)
        WHERE n IS NOT NULL
          AND n.organizationId = $orgId
          AND (${this.authScope.buildVisibilityPredicate('n')})
          AND ANY(label IN labels(n) WHERE label IN ['Decision','Topic','Task','Outcome','Feedback','TranscriptSegment'])
        RETURN
          n.id AS id,
          labels(n)[0] AS label,
          COALESCE(n.title, n.name, n.id) AS title,
          COALESCE(n.summary, n.description, n.text, '') AS textSnippet,
          toString(COALESCE(n.madeAt, n.createdAt, n.updatedAt)) AS date,
          type(rel) AS relationType,
          COALESCE(n.memoryWeight, 0.5) AS memoryWeight
        LIMIT 40
        `,
        { meetingId, orgId: organizationId, userId },
      );

      return result.records.map((record) => {
        const label = String(record.get('label') ?? 'Topic');
        const relationType = String(record.get('relationType') ?? 'RELATED_TO_MEETING');

        return {
          id: String(record.get('id')),
          type: this.labelToType(label),
          title: String(record.get('title') ?? 'Untitled'),
          textSnippet: String(record.get('textSnippet') ?? ''),
          source:
            label === 'TranscriptSegment'
              ? 'meeting_transcript'
              : label === 'Feedback'
                ? 'feedback_store'
                : 'graph_memory',
          date: String(record.get('date') ?? ''),
          semanticScore: 0.5,
          relationDistance: 1,
          sourceConfidence: 0.8,
          relationPath: [relationType],
          whySelected: `Connected to meeting by ${relationType}`,
          metadata: {
            memoryWeight: Number(record.get('memoryWeight') ?? 0.5),
          },
        };
      });
    } catch (error) {
      this.logger.warn('Meeting neighborhood query failed', error);
      return [];
    }
  }

  private async fullTextCandidates(input: {
    organizationId: string;
    userId: string;
    query: string;
    limit: number;
  }): Promise<CandidateNode[]> {
    try {
      const fullTextResult = this.neo4jService.isMemgraph()
        ? await this.memgraphFullTextCandidates(input)
        : await this.neo4jService.runQuery(
        `
        CALL db.index.fulltext.queryNodes('memory_fulltext', $query, { limit: $limit })
        YIELD node, score
        WHERE node.organizationId = $orgId
          AND (${this.authScope.buildVisibilityPredicate('node')})
          AND ANY(label IN labels(node) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
        RETURN
          node.id AS id,
          labels(node)[0] AS label,
          COALESCE(node.title, node.name, node.id) AS title,
          COALESCE(node.summary, node.description, node.text, '') AS textSnippet,
          toString(COALESCE(node.madeAt, node.startTime, node.createdAt, node.updatedAt)) AS date,
          score
        ORDER BY score DESC
        LIMIT $limit
        `,
        {
          orgId: input.organizationId,
          userId: input.userId,
          query: input.query,
          limit: neo4j.int(input.limit),
        },
      );

      if (Array.isArray(fullTextResult)) {
        return fullTextResult;
      }

      return fullTextResult.records.map((record) => {
        const label = String(record.get('label') ?? 'Topic');
        return {
          id: String(record.get('id')),
          type: this.labelToType(label),
          title: String(record.get('title') ?? 'Untitled'),
          textSnippet: String(record.get('textSnippet') ?? ''),
          source: label === 'Feedback' ? 'feedback_store' : 'graph_memory',
          date: String(record.get('date') ?? ''),
          semanticScore: Math.min(1, Number(record.get('score') ?? 0) / 10),
          relationDistance: 3,
          sourceConfidence: 0.65,
          whySelected: 'Lexical full-text fallback match',
        };
      });
    } catch (_error) {
      // Fallback when full-text index is unavailable.
      const fallback = await this.neo4jService.runQuery(
        `
        MATCH (n)
        WHERE n.organizationId = $orgId
          AND (${this.authScope.buildVisibilityPredicate('n')})
          AND ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND (
            toLower(COALESCE(n.title, '')) CONTAINS toLower($query)
            OR toLower(COALESCE(n.summary, '')) CONTAINS toLower($query)
            OR toLower(COALESCE(n.description, '')) CONTAINS toLower($query)
            OR toLower(COALESCE(n.name, '')) CONTAINS toLower($query)
          )
        RETURN
          n.id AS id,
          labels(n)[0] AS label,
          COALESCE(n.title, n.name, n.id) AS title,
          COALESCE(n.summary, n.description, n.text, '') AS textSnippet,
          toString(COALESCE(n.madeAt, n.startTime, n.createdAt, n.updatedAt)) AS date
        LIMIT $limit
        `,
        {
          orgId: input.organizationId,
          userId: input.userId,
          query: input.query,
          limit: neo4j.int(input.limit),
        },
      );

      return fallback.records.map((record) => {
        const label = String(record.get('label') ?? 'Topic');
        return {
          id: String(record.get('id')),
          type: this.labelToType(label),
          title: String(record.get('title') ?? 'Untitled'),
          textSnippet: String(record.get('textSnippet') ?? ''),
          source: label === 'Feedback' ? 'feedback_store' : 'graph_memory',
          date: String(record.get('date') ?? ''),
          semanticScore: 0.45,
          relationDistance: 3,
          sourceConfidence: 0.55,
          whySelected: 'Lexical fallback without full-text index',
        };
      });
    }
  }

  private async memgraphFullTextCandidates(input: {
    organizationId: string;
    userId: string;
    query: string;
    limit: number;
  }): Promise<CandidateNode[]> {
    const branches = this.neo4jService
      .getMemgraphTextIndexes()
      .filter(({ label }) =>
        ['Meeting', 'Decision', 'Topic', 'Task', 'Outcome', 'Feedback'].includes(label),
      )
      .map(
        ({ name }) => `
          CALL text_search.search_all('${name}', $query)
          YIELD node, score
          RETURN node, score
        `,
      )
      .join('\nUNION ALL\n');

    const result = await this.neo4jService.runQuery(
      `
      CALL {
        ${branches}
      }
      WHERE node.organizationId = $orgId
        AND (${this.authScope.buildVisibilityPredicate('node')})
        AND ANY(label IN labels(node) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
      RETURN
        node.id AS id,
        labels(node)[0] AS label,
        COALESCE(node.title, node.name, node.id) AS title,
        COALESCE(node.summary, node.description, node.text, '') AS textSnippet,
        toString(COALESCE(node.madeAt, node.startTime, node.createdAt, node.updatedAt)) AS date,
        score
      ORDER BY score DESC
      LIMIT $limit
      `,
      {
        orgId: input.organizationId,
        userId: input.userId,
        query: input.query,
        limit: neo4j.int(input.limit),
      },
    );

    return result.records.map((record) => {
      const label = String(record.get('label') ?? 'Topic');
      return {
        id: String(record.get('id')),
        type: this.labelToType(label),
        title: String(record.get('title') ?? 'Untitled'),
        textSnippet: String(record.get('textSnippet') ?? ''),
        source: label === 'Feedback' ? 'feedback_store' : 'graph_memory',
        date: String(record.get('date') ?? ''),
        semanticScore: Math.min(1, Number(record.get('score') ?? 0) / 10),
        relationDistance: 3,
        sourceConfidence: 0.65,
        whySelected: 'Lexical full-text fallback match',
      };
    });
  }

  private dedupeCandidates(candidates: CandidateNode[]): CandidateNode[] {
    const map = new Map<string, CandidateNode>();

    for (const candidate of candidates) {
      const key = `${candidate.type}:${candidate.id}`;
      const existing = map.get(key);
      if (!existing || candidate.semanticScore > existing.semanticScore) {
        map.set(key, candidate);
      }
    }

    return Array.from(map.values());
  }

  private applyCandidateFilters(
    candidates: CandidateNode[],
    filters?: {
      types?: RetrievalItemType[];
      since?: string;
      until?: string;
    },
  ): CandidateNode[] {
    if (!filters) {
      return candidates;
    }

    const since = filters.since ? Date.parse(filters.since) : Number.NEGATIVE_INFINITY;
    const until = filters.until ? Date.parse(filters.until) : Number.POSITIVE_INFINITY;

    return candidates.filter((candidate) => {
      if (filters.types && filters.types.length > 0 && !filters.types.includes(candidate.type)) {
        return false;
      }

      if (candidate.date) {
        const parsed = Date.parse(candidate.date);
        if (!Number.isNaN(parsed) && (parsed < since || parsed > until)) {
          return false;
        }
      }

      return true;
    });
  }

  private labelToType(label: string): RetrievalItemType {
    switch (label) {
      case 'Meeting':
        return 'meeting';
      case 'Decision':
        return 'decision';
      case 'Topic':
        return 'topic';
      case 'Task':
        return 'task';
      case 'Outcome':
        return 'outcome';
      case 'Feedback':
        return 'feedback';
      default:
        return 'insight';
    }
  }
}
