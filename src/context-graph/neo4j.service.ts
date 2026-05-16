import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import neo4j, { Driver, ManagedTransaction, QueryResult, RecordShape, Session } from 'neo4j-driver';

export type GraphDbProvider = 'neo4j' | 'memgraph';
export type Neo4jQueryResult = QueryResult<RecordShape>;
export type GraphQueryResult = Neo4jQueryResult;

interface GraphDbConfig {
  provider: GraphDbProvider;
  uri: string;
  username?: string;
  password?: string;
}

interface ConstraintSpec {
  label: string;
  property: string;
  name: string;
}

interface IndexSpec {
  label: string;
  property: string;
}

interface TextIndexSpec {
  name: string;
  label: string;
  properties: string[];
}

interface VectorIndexSpec {
  name: string;
  label: string;
  property: string;
}

const UNIQUE_CONSTRAINTS: ConstraintSpec[] = [
  { name: 'user_id', label: 'User', property: 'id' },
  { name: 'org_id', label: 'Organization', property: 'id' },
  { name: 'meeting_id', label: 'Meeting', property: 'id' },
  { name: 'decision_id', label: 'Decision', property: 'id' },
  { name: 'segment_id', label: 'TranscriptSegment', property: 'id' },
  { name: 'task_id', label: 'Task', property: 'id' },
  { name: 'conversation_id', label: 'Conversation', property: 'id' },
  { name: 'topic_id', label: 'Topic', property: 'id' },
  { name: 'trace_id', label: 'AITrace', property: 'traceId' },
  { name: 'tool_call_id', label: 'ToolCall', property: 'id' },
  { name: 'action_id', label: 'Action', property: 'id' },
  { name: 'outcome_id', label: 'Outcome', property: 'id' },
  { name: 'org_context_id', label: 'OrganizationContext', property: 'id' },
  { name: 'feedback_id', label: 'Feedback', property: 'id' },
];

const PROPERTY_INDEXES: IndexSpec[] = [
  { label: 'User', property: 'email' },
  { label: 'Meeting', property: 'organizationId' },
  { label: 'Meeting', property: 'status' },
  { label: 'Decision', property: 'organizationId' },
  { label: 'Decision', property: 'status' },
  { label: 'Task', property: 'organizationId' },
  { label: 'Task', property: 'status' },
  { label: 'Conversation', property: 'organizationId' },
  { label: 'Topic', property: 'organizationId' },
  { label: 'AITrace', property: 'organizationId' },
  { label: 'Action', property: 'userId' },
  { label: 'Action', property: 'actionType' },
  { label: 'OrganizationContext', property: 'organizationId' },
  { label: 'Meeting', property: 'expiresAt' },
  { label: 'Decision', property: 'expiresAt' },
  { label: 'Topic', property: 'expiresAt' },
  { label: 'AITrace', property: 'expiresAt' },
  { label: 'ToolCall', property: 'expiresAt' },
  { label: 'Action', property: 'expiresAt' },
  { label: 'Outcome', property: 'expiresAt' },
  { label: 'TranscriptSegment', property: 'expiresAt' },
  { label: 'Message', property: 'expiresAt' },
  { label: 'Feedback', property: 'organizationId' },
  { label: 'Feedback', property: 'sourceType' },
  ...UNIQUE_CONSTRAINTS.map(({ label, property }) => ({ label, property })),
];

const TEXT_INDEXES: TextIndexSpec[] = [
  {
    name: 'memory_meeting_text',
    label: 'Meeting',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_decision_text',
    label: 'Decision',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_topic_text',
    label: 'Topic',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_task_text',
    label: 'Task',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_outcome_text',
    label: 'Outcome',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_feedback_text',
    label: 'Feedback',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
  {
    name: 'memory_segment_text',
    label: 'TranscriptSegment',
    properties: ['title', 'summary', 'description', 'name', 'text'],
  },
];

const VECTOR_INDEXES: VectorIndexSpec[] = [
  { name: 'meeting_embedding', label: 'Meeting', property: 'embedding' },
  { name: 'decision_embedding', label: 'Decision', property: 'embedding' },
  { name: 'topic_embedding', label: 'Topic', property: 'embedding' },
  { name: 'message_embedding', label: 'Message', property: 'embedding' },
  { name: 'feedback_embedding', label: 'Feedback', property: 'embedding' },
];

const MEMGRAPH_VECTOR_CAPACITY = 100_000;

@Injectable()
export class Neo4jService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Neo4jService.name);
  private driver: Driver | null = null;
  private provider: GraphDbProvider = 'neo4j';

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const config = this.resolveGraphConfig();

    if (!config) {
      this.logger.warn(
        'Context graph database not configured (GRAPH_DB_URI or legacy NEO4J_URI required) - context graph features disabled',
      );
      return;
    }

    this.provider = config.provider;

    try {
      const authToken =
        config.username || config.password
          ? neo4j.auth.basic(config.username ?? '', config.password ?? '')
          : undefined;

      this.driver = neo4j.driver(config.uri, authToken, {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 30000,
        connectionTimeout: 30000,
      });

      await this.driver.verifyConnectivity();
      this.logger.log(`Context graph connected successfully (${this.provider})`);

      await this.initializeSchema();
    } catch (error) {
      this.logger.error(`Failed to connect to context graph (${this.provider})`, error);
      this.driver = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.driver) {
      this.logger.log('Closing context graph connection');
      await this.driver.close();
    }
  }

  isAvailable(): boolean {
    return this.driver !== null;
  }

  getProvider(): GraphDbProvider {
    return this.provider;
  }

  isMemgraph(): boolean {
    return this.provider === 'memgraph';
  }

  session(database?: string): Session {
    if (!this.driver) {
      throw new Error('Context graph database is not configured');
    }

    if (this.provider === 'memgraph') {
      return this.driver.session();
    }

    return this.driver.session({ database: database ?? 'neo4j' });
  }

  async runQuery(cypher: string, params?: Record<string, unknown>): Promise<Neo4jQueryResult> {
    const session = this.session();
    try {
      return await session.run(cypher, params);
    } finally {
      await session.close();
    }
  }

  async runWriteQuery(cypher: string, params?: Record<string, unknown>): Promise<Neo4jQueryResult> {
    const session = this.session();
    try {
      return await session.executeWrite((tx: ManagedTransaction) => tx.run(cypher, params));
    } finally {
      await session.close();
    }
  }

  vectorSearchClause(indexName: string, nodeAlias = 'node', scoreAlias = 'score'): string {
    if (this.provider === 'memgraph') {
      return `CALL vector_search.search('${indexName}', $k, $embedding)
      YIELD node AS ${nodeAlias}, similarity AS ${scoreAlias}`;
    }

    return `CALL db.index.vector.queryNodes('${indexName}', $k, $embedding)
      YIELD node AS ${nodeAlias}, score AS ${scoreAlias}`;
  }

  getMemgraphTextIndexes(): TextIndexSpec[] {
    return TEXT_INDEXES;
  }

  private resolveGraphConfig(): GraphDbConfig | null {
    const graphUri = this.nonEmpty(this.configService.get('GRAPH_DB_URI'));
    const legacyUri = this.nonEmpty(this.configService.get('NEO4J_URI'));

    if (graphUri) {
      return {
        provider: this.configService.get('GRAPH_DB_PROVIDER') ?? 'memgraph',
        uri: graphUri,
        username: this.nonEmpty(this.configService.get('GRAPH_DB_USERNAME')),
        password: this.nonEmpty(this.configService.get('GRAPH_DB_PASSWORD')),
      };
    }

    if (legacyUri) {
      return {
        provider: 'neo4j',
        uri: legacyUri,
        username: this.nonEmpty(this.configService.get('NEO4J_USERNAME')),
        password: this.nonEmpty(this.configService.get('NEO4J_PASSWORD')),
      };
    }

    return null;
  }

  private nonEmpty(value: string | undefined): string | undefined {
    return value?.trim() ? value.trim() : undefined;
  }

  private async initializeSchema(): Promise<void> {
    this.logger.log(`Initializing context graph schema (${this.provider})...`);

    if (this.provider === 'memgraph') {
      await this.initializeMemgraphSchema();
      return;
    }

    await this.initializeNeo4jSchema();
  }

  private async initializeNeo4jSchema(): Promise<void> {
    const constraints = UNIQUE_CONSTRAINTS.map(
      ({ name, label, property }) =>
        `CREATE CONSTRAINT ${name} IF NOT EXISTS FOR (n:${label}) REQUIRE n.${property} IS UNIQUE`,
    );

    const indexes = [
      ...PROPERTY_INDEXES.map(
        ({ label, property }) =>
          `CREATE INDEX ${label.toLowerCase()}_${property.toLowerCase()} IF NOT EXISTS FOR (n:${label}) ON (n.${property})`,
      ),
      `CREATE FULLTEXT INDEX memory_fulltext IF NOT EXISTS
       FOR (n:Meeting|Decision|Topic|Task|Outcome|Feedback|TranscriptSegment)
       ON EACH [n.title, n.summary, n.description, n.name, n.text]`,
    ];

    const vectorIndexes = VECTOR_INDEXES.map(
      ({ name, label, property }) => `CREATE VECTOR INDEX ${name} IF NOT EXISTS
       FOR (n:${label}) ON n.${property}
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
    );

    await this.runSchemaStatements([...constraints, ...indexes, ...vectorIndexes]);
    this.logger.log('Neo4j schema initialized');
  }

  private async initializeMemgraphSchema(): Promise<void> {
    const constraints = UNIQUE_CONSTRAINTS.map(
      ({ label, property }) =>
        `CREATE CONSTRAINT ON (n:${label}) ASSERT n.${property} IS UNIQUE`,
    );

    const indexKeys = new Set<string>();
    const indexes = PROPERTY_INDEXES.filter(({ label, property }) => {
      const key = `${label}.${property}`;
      if (indexKeys.has(key)) return false;
      indexKeys.add(key);
      return true;
    }).map(({ label, property }) => `CREATE INDEX ON :${label}(${property})`);

    const textIndexes = TEXT_INDEXES.map(
      ({ name, label, properties }) =>
        `CREATE TEXT INDEX ${name} ON :${label}(${properties.join(', ')})`,
    );

    const vectorIndexes = VECTOR_INDEXES.map(
      ({ name, label, property }) =>
        `CREATE VECTOR INDEX ${name} ON :${label}(${property}) WITH CONFIG {"dimension": 1536, "capacity": ${MEMGRAPH_VECTOR_CAPACITY}, "metric": "cos", "scalar_kind": "f32"}`,
    );

    await this.runSchemaStatements([...constraints, ...indexes, ...textIndexes, ...vectorIndexes]);
    await this.verifyMemgraphSearchIndexes();
    this.logger.log('Memgraph schema initialized');
  }

  private async runSchemaStatements(statements: string[]): Promise<void> {
    const session = this.session();
    try {
      for (const statement of statements) {
        try {
          await session.run(statement);
        } catch (error) {
          this.logger.debug(`Schema statement skipped or unsupported: ${statement}`, error);
        }
      }
    } finally {
      await session.close();
    }
  }

  private async verifyMemgraphSearchIndexes(): Promise<void> {
    const session = this.session();
    const zeroEmbedding = Array.from({ length: 1536 }, () => 0);

    try {
      for (const { name } of VECTOR_INDEXES) {
        try {
          await session.run(
            `
            CALL vector_search.search('${name}', 1, $embedding)
            YIELD node
            RETURN count(node) AS checked
            `,
            { embedding: zeroEmbedding },
          );
        } catch (error) {
          throw new Error(`Required Memgraph vector index is unavailable: ${name}`, {
            cause: error,
          });
        }
      }

      for (const { name } of TEXT_INDEXES) {
        try {
          await session.run(`
            CALL text_search.search_all('${name}', '__collabute_schema_probe__', 1)
            YIELD node
            RETURN count(node) AS checked
          `);
        } catch (error) {
          throw new Error(`Required Memgraph text index is unavailable: ${name}`, {
            cause: error,
          });
        }
      }
    } finally {
      await session.close();
    }
  }
}
