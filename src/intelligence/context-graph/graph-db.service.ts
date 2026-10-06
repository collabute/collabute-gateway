import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigService } from '@/core/config/config.service';
import neo4j, {
  Config as DriverConfig,
  Driver,
  Integer,
  ManagedTransaction,
  QueryResult,
  Record as GraphRecord,
  RecordShape,
  Session,
} from 'neo4j-driver';

export type GraphQueryResult = QueryResult<RecordShape>;
export { GraphRecord };

interface GraphDbConfig {
  uri: string;
  username?: string;
  password?: string;
  caCert?: string;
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

const DEFAULT_LOCAL_URI = 'bolt://localhost:7687';

const UNIQUE_CONSTRAINTS: ConstraintSpec[] = [
  { name: 'hub_document_id', label: 'HubDocument', property: 'id' },
  { name: 'hub_document_section_id', label: 'HubDocumentSection', property: 'id' },
  { name: 'document_chat_context_id', label: 'DocumentChatContext', property: 'id' },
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
  // Participant-entity layer (pre-meeting briefings). Person is keyed by a
  // derived `key` (normalized email + '|' + organizationId, or name|orgId when
  // emailless) so the MERGE upsert is idempotent and scoped per organization.
  { name: 'person_key', label: 'Person', property: 'key' },
  { name: 'calendar_event_id', label: 'CalendarEvent', property: 'id' },
  { name: 'agent_memory_id', label: 'AgentMemory', property: 'id' },
  { name: 'company_brain_source_id', label: 'CompanyBrainSource', property: 'id' },
  { name: 'company_brain_chunk_id', label: 'CompanyBrainChunk', property: 'id' },
];

const PROPERTY_INDEXES: IndexSpec[] = [
  { label: 'HubDocument', property: 'organizationId' },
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
  { label: 'Person', property: 'organizationId' },
  { label: 'Person', property: 'email' },
  { label: 'CalendarEvent', property: 'organizationId' },
  { label: 'AgentMemory', property: 'organizationId' },
  { label: 'AgentMemory', property: 'userId' },
  { label: 'AgentMemory', property: 'expiresAt' },
  { label: 'CompanyBrainSource', property: 'organizationId' },
  { label: 'CompanyBrainSource', property: 'status' },
  { label: 'CompanyBrainChunk', property: 'organizationId' },
  { label: 'CompanyBrainChunk', property: 'sourceId' },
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
  {
    name: 'memory_company_brain_chunk_text',
    label: 'CompanyBrainChunk',
    properties: ['content'],
  },
];

const VECTOR_INDEXES: VectorIndexSpec[] = [
  { name: 'hub_document_embedding', label: 'HubDocumentSection', property: 'embedding' },
  { name: 'meeting_embedding', label: 'Meeting', property: 'embedding' },
  { name: 'decision_embedding', label: 'Decision', property: 'embedding' },
  { name: 'topic_embedding', label: 'Topic', property: 'embedding' },
  { name: 'message_embedding', label: 'Message', property: 'embedding' },
  { name: 'feedback_embedding', label: 'Feedback', property: 'embedding' },
  {
    name: 'company_brain_chunk_embedding',
    label: 'CompanyBrainChunk',
    property: 'embedding',
  },
];

const MEMGRAPH_VECTOR_CAPACITY = 100_000;

/** Memgraph Bolt driver expects integer params for LIMIT-style clauses. */
export function graphInt(value: number): Integer {
  return neo4j.int(value);
}

@Injectable()
export class GraphDbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GraphDbService.name);
  private driver: Driver | null = null;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const config = this.resolveGraphConfig();

    if (!config) {
      this.logger.warn(
        'Memgraph not configured (GRAPH_DB_URI required in non-development) - context graph features disabled',
      );
      return;
    }

    try {
      const authToken =
        config.username || config.password
          ? neo4j.auth.basic(config.username ?? '', config.password ?? '')
          : undefined;

      this.driver = neo4j.driver(config.uri, authToken, {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 30000,
        connectionTimeout: 30000,
        ...this.tlsOptions(config.caCert),
      });

      await this.driver.verifyConnectivity();
      this.logger.log(
        `Memgraph connected successfully (${config.uri}, TLS ${config.caCert ? 'on' : 'off'})`,
      );

      await this.initializeSchema();
    } catch (error) {
      this.logger.error('Failed to connect to Memgraph', error);
      if (this.driver) {
        await this.driver.close().catch(() => undefined);
      }
      this.driver = null;

      const isProduction = this.configService.get('NODE_ENV') === 'production';
      const graphExplicitlyConfigured = Boolean(
        this.nonEmpty(this.configService.get('GRAPH_DB_URI')),
      );
      if (isProduction && graphExplicitlyConfigured) {
        throw error;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.driver) {
      this.logger.log('Closing Memgraph connection');
      await this.driver.close();
    }
  }

  isAvailable(): boolean {
    return this.driver !== null;
  }

  session(): Session {
    if (!this.driver) {
      throw new Error('Memgraph is not configured');
    }

    return this.driver.session();
  }

  async runQuery(cypher: string, params?: Record<string, unknown>): Promise<GraphQueryResult> {
    const session = this.session();
    try {
      return await session.run(cypher, params);
    } finally {
      await session.close();
    }
  }

  async runWriteQuery(cypher: string, params?: Record<string, unknown>): Promise<GraphQueryResult> {
    const session = this.session();
    try {
      return await session.executeWrite((tx: ManagedTransaction) => tx.run(cypher, params));
    } finally {
      await session.close();
    }
  }

  vectorSearchClause(indexName: string, nodeAlias = 'node', scoreAlias = 'score'): string {
    return `CALL vector_search.search('${indexName}', $k, $embedding)
      YIELD node AS ${nodeAlias}, similarity AS ${scoreAlias}
      WITH *`;
  }

  getTextIndexes(): TextIndexSpec[] {
    return TEXT_INDEXES;
  }

  /** Whole days since a node's updated/created timestamp (Memgraph lacks duration.between). */
  ageInDaysExpression(nodeAlias = 'n'): string {
    const ref = `coalesce(${nodeAlias}.updatedAt, ${nodeAlias}.createdAt, datetime())`;
    return `(datetime() - ${ref}).day`;
  }

  private resolveGraphConfig(): GraphDbConfig | null {
    const configuredUri = this.nonEmpty(this.configService.get('GRAPH_DB_URI'));
    const isDevelopment = this.configService.get('NODE_ENV') === 'development';
    const uri = configuredUri ?? (isDevelopment ? DEFAULT_LOCAL_URI : undefined);

    if (!uri) {
      return null;
    }

    return {
      uri,
      username: this.nonEmpty(this.configService.get('GRAPH_DB_USERNAME')),
      password: this.nonEmpty(this.configService.get('GRAPH_DB_PASSWORD')),
      caCert: this.nonEmpty(this.configService.get('GRAPH_DB_CA_CERT')),
    };
  }

  /**
   * Bolt TLS that trusts only the CA in GRAPH_DB_CA_CERT. The driver verifies the
   * certificate chain and that the certificate names the host in GRAPH_DB_URI.
   */
  private tlsOptions(caCert: string | undefined): Partial<DriverConfig> {
    if (!caCert) return {};

    const pem = caCert.includes('-----BEGIN')
      ? caCert.replace(/\\n/g, '\n')
      : Buffer.from(caCert, 'base64').toString('utf8');
    // The driver only accepts trusted certificates as file paths.
    const caPath = join(tmpdir(), 'collabute-memgraph-ca.pem');
    writeFileSync(caPath, pem, { mode: 0o600 });

    return {
      encrypted: 'ENCRYPTION_ON',
      trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES',
      trustedCertificates: [caPath],
    };
  }

  private nonEmpty(value: string | undefined): string | undefined {
    return value?.trim() ? value.trim() : undefined;
  }

  private async initializeSchema(): Promise<void> {
    this.logger.log('Initializing Memgraph schema...');

    const constraints = UNIQUE_CONSTRAINTS.map(
      ({ label, property }) => `CREATE CONSTRAINT ON (n:${label}) ASSERT n.${property} IS UNIQUE`,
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
    await this.verifySearchIndexes();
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

  private async verifySearchIndexes(): Promise<void> {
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
          const wrappedError = new Error(`Required Memgraph vector index is unavailable: ${name}`);
          (wrappedError as Error & { cause?: unknown }).cause = error;
          throw wrappedError;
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
          const wrappedError = new Error(`Required Memgraph text index is unavailable: ${name}`);
          (wrappedError as Error & { cause?: unknown }).cause = error;
          throw wrappedError;
        }
      }
    } finally {
      await session.close();
    }
  }
}
