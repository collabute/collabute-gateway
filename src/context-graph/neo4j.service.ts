import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import neo4j, { Driver, Session, QueryResult, RecordShape, ManagedTransaction } from 'neo4j-driver';

export type Neo4jQueryResult = QueryResult<RecordShape>;

@Injectable()
export class Neo4jService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Neo4jService.name);
  private driver: Driver | null = null;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit(): Promise<void> {
    const uri = this.configService.get('NEO4J_URI');
    const username = this.configService.get('NEO4J_USERNAME');
    const password = this.configService.get('NEO4J_PASSWORD');

    if (!uri || !username || !password) {
      this.logger.warn(
        'Neo4j not configured (NEO4J_URI, NEO4J_USERNAME, NEO4J_PASSWORD required) - Context graph features disabled',
      );
      return;
    }

    try {
      this.driver = neo4j.driver(uri, neo4j.auth.basic(username, password), {
        maxConnectionPoolSize: 50,
        connectionAcquisitionTimeout: 30000,
        connectionTimeout: 30000,
      });

      await this.driver.verifyConnectivity();
      this.logger.log('Neo4j connected successfully');

      await this.initializeSchema();
    } catch (error) {
      this.logger.error('Failed to connect to Neo4j', error);
      this.driver = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.driver) {
      this.logger.log('Closing Neo4j connection');
      await this.driver.close();
    }
  }

  isAvailable(): boolean {
    return this.driver !== null;
  }

  session(database?: string): Session {
    if (!this.driver) {
      throw new Error('Neo4j is not configured');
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

  private async initializeSchema(): Promise<void> {
    this.logger.log('Initializing Neo4j schema...');

    const constraints = [
      'CREATE CONSTRAINT user_id IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE',
      'CREATE CONSTRAINT org_id IF NOT EXISTS FOR (o:Organization) REQUIRE o.id IS UNIQUE',
      'CREATE CONSTRAINT meeting_id IF NOT EXISTS FOR (m:Meeting) REQUIRE m.id IS UNIQUE',
      'CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE',
      'CREATE CONSTRAINT segment_id IF NOT EXISTS FOR (s:TranscriptSegment) REQUIRE s.id IS UNIQUE',
      'CREATE CONSTRAINT task_id IF NOT EXISTS FOR (t:Task) REQUIRE t.id IS UNIQUE',
      'CREATE CONSTRAINT conversation_id IF NOT EXISTS FOR (c:Conversation) REQUIRE c.id IS UNIQUE',
      'CREATE CONSTRAINT topic_id IF NOT EXISTS FOR (t:Topic) REQUIRE t.id IS UNIQUE',
      'CREATE CONSTRAINT trace_id IF NOT EXISTS FOR (t:AITrace) REQUIRE t.traceId IS UNIQUE',
      'CREATE CONSTRAINT tool_call_id IF NOT EXISTS FOR (tc:ToolCall) REQUIRE tc.id IS UNIQUE',
      'CREATE CONSTRAINT action_id IF NOT EXISTS FOR (a:Action) REQUIRE a.id IS UNIQUE',
      'CREATE CONSTRAINT outcome_id IF NOT EXISTS FOR (o:Outcome) REQUIRE o.id IS UNIQUE',
      'CREATE CONSTRAINT org_context_id IF NOT EXISTS FOR (oc:OrganizationContext) REQUIRE oc.id IS UNIQUE',
      'CREATE CONSTRAINT feedback_id IF NOT EXISTS FOR (f:Feedback) REQUIRE f.id IS UNIQUE',
    ];

    const indexes = [
      'CREATE INDEX user_email IF NOT EXISTS FOR (u:User) ON (u.email)',
      'CREATE INDEX meeting_org IF NOT EXISTS FOR (m:Meeting) ON (m.organizationId)',
      'CREATE INDEX meeting_status IF NOT EXISTS FOR (m:Meeting) ON (m.status)',
      'CREATE INDEX decision_org IF NOT EXISTS FOR (d:Decision) ON (d.organizationId)',
      'CREATE INDEX decision_status IF NOT EXISTS FOR (d:Decision) ON (d.status)',
      'CREATE INDEX task_org IF NOT EXISTS FOR (t:Task) ON (t.organizationId)',
      'CREATE INDEX task_status IF NOT EXISTS FOR (t:Task) ON (t.status)',
      'CREATE INDEX conversation_org IF NOT EXISTS FOR (c:Conversation) ON (c.organizationId)',
      'CREATE INDEX topic_org IF NOT EXISTS FOR (t:Topic) ON (t.organizationId)',
      'CREATE INDEX trace_org IF NOT EXISTS FOR (t:AITrace) ON (t.organizationId)',
      'CREATE INDEX action_user IF NOT EXISTS FOR (a:Action) ON (a.userId)',
      'CREATE INDEX action_type IF NOT EXISTS FOR (a:Action) ON (a.actionType)',
      'CREATE INDEX org_context_org IF NOT EXISTS FOR (oc:OrganizationContext) ON (oc.organizationId)',
      // Memory lifecycle indexes for TTL cleanup
      'CREATE INDEX meeting_expires IF NOT EXISTS FOR (m:Meeting) ON (m.expiresAt)',
      'CREATE INDEX decision_expires IF NOT EXISTS FOR (d:Decision) ON (d.expiresAt)',
      'CREATE INDEX topic_expires IF NOT EXISTS FOR (t:Topic) ON (t.expiresAt)',
      'CREATE INDEX trace_expires IF NOT EXISTS FOR (t:AITrace) ON (t.expiresAt)',
      'CREATE INDEX toolcall_expires IF NOT EXISTS FOR (tc:ToolCall) ON (tc.expiresAt)',
      'CREATE INDEX action_expires IF NOT EXISTS FOR (a:Action) ON (a.expiresAt)',
      'CREATE INDEX outcome_expires IF NOT EXISTS FOR (o:Outcome) ON (o.expiresAt)',
      'CREATE INDEX segment_expires IF NOT EXISTS FOR (s:TranscriptSegment) ON (s.expiresAt)',
      'CREATE INDEX message_expires IF NOT EXISTS FOR (m:Message) ON (m.expiresAt)',
      'CREATE INDEX feedback_org IF NOT EXISTS FOR (f:Feedback) ON (f.organizationId)',
      'CREATE INDEX feedback_source_type IF NOT EXISTS FOR (f:Feedback) ON (f.sourceType)',
      `CREATE FULLTEXT INDEX memory_fulltext IF NOT EXISTS\n       FOR (n:Meeting|Decision|Topic|Task|Outcome|Feedback|TranscriptSegment)\n       ON EACH [n.title, n.summary, n.description, n.name, n.text]`,
    ];

    // Vector indexes for semantic search (1536 dims = text-embedding-3-large)
    const vectorIndexes = [
      `CREATE VECTOR INDEX meeting_embedding IF NOT EXISTS
       FOR (m:Meeting) ON m.embedding
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
      `CREATE VECTOR INDEX decision_embedding IF NOT EXISTS
       FOR (d:Decision) ON d.embedding
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
      `CREATE VECTOR INDEX topic_embedding IF NOT EXISTS
       FOR (t:Topic) ON t.embedding
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
      `CREATE VECTOR INDEX message_embedding IF NOT EXISTS
       FOR (m:Message) ON m.embedding
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
      `CREATE VECTOR INDEX feedback_embedding IF NOT EXISTS
       FOR (f:Feedback) ON f.embedding
       OPTIONS {indexConfig: {
         \`vector.dimensions\`: 1536,
         \`vector.similarity_function\`: 'cosine'
       }}`,
    ];

    const session = this.session();
    try {
      for (const constraint of constraints) {
        try {
          await session.run(constraint);
        } catch (_error) {
          this.logger.debug(`Constraint may already exist: ${constraint}`);
        }
      }

      for (const index of indexes) {
        try {
          await session.run(index);
        } catch (_error) {
          this.logger.debug(`Index may already exist: ${index}`);
        }
      }

      for (const vectorIndex of vectorIndexes) {
        try {
          await session.run(vectorIndex);
        } catch (_error) {
          this.logger.debug(`Vector index may already exist or not supported`);
        }
      }

      this.logger.log('Neo4j schema initialized');
    } finally {
      await session.close();
    }
  }
}
