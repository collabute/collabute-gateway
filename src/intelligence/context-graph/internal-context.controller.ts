import { FoldersService } from '@/product/folders/folders.service';
import type { FolderInstructions } from '@/product/folders/folders.types';
import {
  Body,
  Controller,
  Headers,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { user as userTable } from '@/database/schema';
import { Public } from '@/core/common/decorators/public.decorator';
import {
  ContextRetrievalService,
  type RetrievedContext,
  type TeamMemberAssignmentContext,
} from './services/context-retrieval.service';
import { EmbeddingService } from './services/embedding.service';
import { MemoryInjectorService } from './services/memory-injector.service';
import { ContextPublisherService } from './services/context-publisher.service';
import {
  ParticipantContextService,
  type OpenProblem,
  type RelationshipContextResult,
  type UpsertParticipantsResult,
} from './services/participant-context.service';
import {
  MEMORY_INTENTS,
  type MemoryInjectionRequest,
  type MemoryInjectionResponse,
} from './interfaces/memory-injection.interface';
import {
  BEHAVIOR_LEARNING_SERVICE,
  type BehaviorLearningWriter,
  type TrustEvaluationInput,
  type TrustOutcomeInput,
} from './interfaces/behavior-learning.interface';
import { AgentMemoryRouterService } from './services/agent-memory-router.service';
import {
  MEMORY_READ_PURPOSES,
  type MemorySearchResponse,
} from '@/intelligence/user-memory/user-memory.types';
import { safeErrorSummary } from '@/intelligence/user-memory/user-memory.embedding';
import { CompanyBrainService, type CompanyBrainSourceType } from './services/company-brain.service';

const companyBrainIngestSchema = z.object({
  organizationId: z.string().trim().min(1),
  createdBy: z.string().trim().min(1),
  title: z.string().trim().min(1).max(300),
  content: z
    .string()
    .max(250_000)
    .refine((content) => content.trim().length > 0, 'Source content cannot be blank'),
  sourceType: z.enum(['meeting_transcript', 'document', 'notes', 'pasted_text']),
  sourceRef: z.string().trim().min(1).max(1000).optional(),
  meetingId: z.string().trim().min(1).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  sourceId: z.string().trim().min(1).optional(),
});

const companyBrainSearchSchema = z.object({
  organizationId: z.string().trim().min(1),
  query: z.string().trim().min(1).max(10_000),
  embedding: z.array(z.number()).length(1536).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const companyBrainGetSchema = z.object({
  organizationId: z.string().trim().min(1),
  sourceId: z.string().trim().min(1),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const companyBrainListSchema = z.object({
  organizationId: z.string().trim().min(1),
  status: z.enum(['ready', 'removed']).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

const companyBrainRemoveSchema = z.object({
  organizationId: z.string().trim().min(1),
  sourceId: z.string().trim().min(1),
  removedBy: z.string().trim().min(1),
});

interface GetUserContextRequest {
  userId: string;
  organizationId: string;
}

interface GetUserContextResponse {
  recentMeetings: Array<{
    id: string;
    title: string;
    summary?: string;
    startTime: string;
  }>;
  pendingTasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
  }>;
  recentDecisions: Array<{
    id: string;
    title: string;
    description: string;
    decisionType: string;
  }>;
  frequentTopics: Array<{
    id: string;
    name: string;
  }>;
}

interface RetrieveContextRequest {
  query: string;
  embedding: number[];
  userId: string;
  organizationId: string;
  maxResults?: number;
}

interface GetSuggestionContextRequest {
  userId: string;
  organizationId: string;
  meetingId: string;
  meetingTopic?: string;
}

interface SuggestionOutcome {
  type: string;
  title: string;
  outcome: 'approved' | 'rejected' | 'modified';
  modifications?: string[];
}

interface UserSuggestionPreferences {
  priorityBias?: 'increase' | 'decrease';
  prefersVerbStartTitles?: boolean;
  averageModificationRate?: number;
}

interface GetSuggestionContextResponse {
  recentDecisions: Array<{
    id: string;
    title: string;
    description: string;
    decisionType: string;
    madeAt: string;
  }>;
  pastSuggestionOutcomes: SuggestionOutcome[];
  userPreferences: UserSuggestionPreferences;
}

interface GetExistingDecisionsRequest {
  organizationId: string;
  timeWindowDays?: number;
  limit?: number;
}

interface ExistingDecision {
  id: string;
  title: string;
  description: string;
  decisionType: string;
  sourceType: string;
  sourceId?: string;
  madeAt: string;
}

interface GetExistingDecisionsResponse {
  decisions: ExistingDecision[];
}

interface EmbedRequest {
  texts: string[];
}

interface EmbedResponse {
  embeddings: number[][];
}

interface AutoAssignContextRequest {
  organizationId: string;
  taskTitle: string;
  taskDescription?: string;
}

interface AutoAssignContextResponse {
  memberContexts: TeamMemberAssignmentContext[];
}

interface SuggestionFeedbackRequest {
  suggestionId: string;
  organizationId: string;
  userId: string;
  action: 'sent' | 'skipped';
  ruleId: string;
  suggestionType?: string;
  channelId?: string;
}

const trustToolRiskSchema = z.enum(['read', 'mutate_internal', 'mutate_external', 'destructive']);

const recordTrustOutcomeSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  outcome: z.enum(['accepted', 'edited', 'dismissed']),
  actionKind: z.string().trim().min(1).max(120),
  surface: z.string().trim().min(1).max(80),
  toolRisk: trustToolRiskSchema.optional(),
  provider: z.string().trim().min(1).max(80).optional(),
  targetType: z.string().trim().min(1).max(80).optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  autoExecuted: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  occurredAt: z.string().datetime().optional(),
});

const participantSchema = z.object({
  email: z.string().trim().max(320).optional(),
  name: z.string().trim().max(320).optional(),
});

const upsertParticipantsSchema = z.object({
  organizationId: z.string().trim().min(1).max(160),
  participants: z.array(participantSchema).max(200),
  source: z.enum(['calendar', 'meeting_transcript']),
  meetingId: z.string().trim().min(1).max(160).optional(),
});

const relationshipParticipantSchema = z.object({
  email: z.string().trim().min(1).max(320),
  name: z.string().trim().max(320).optional(),
});

const relationshipContextSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  meetingTitle: z.string().trim().max(500).optional(),
  participants: z.array(relationshipParticipantSchema).max(200),
});

const openProblemsSchema = z.object({
  organizationId: z.string().trim().min(1).max(160),
  attendeeEmails: z.array(z.string().trim().min(1).max(320)).max(200),
});

const agentMemorySchema = z.object({
  id: z.string().trim().min(1).max(160),
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  type: z.enum(['fact', 'preference', 'decision', 'context']),
  content: z.string().trim().min(1).max(10_000),
  source: z.enum(['conversation', 'meeting', 'user_explicit']),
  confidence: z.number().min(0).max(1),
  expiresAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  lastReferencedAt: z.string().datetime(),
});

const agentMemoryStoreSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  conversationId: z.string().trim().min(1).max(200).optional(),
  memories: z.array(agentMemorySchema).min(1).max(8),
});

const memorySearchSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  query: z.string().trim().min(1).max(10_000),
  // Larger limits are capped at MEMORY_SEARCH_MAX_LIMIT (20).
  limit: z.number().int().min(1).optional(),
});

const forgetConversationSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  conversationId: z.string().trim().min(1).max(200),
});

const evaluateTrustSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  organizationId: z.string().trim().min(1).max(160),
  actionKind: z.string().trim().min(1).max(120),
  surface: z.string().trim().min(1).max(80),
  toolRisk: trustToolRiskSchema,
  provider: z.string().trim().min(1).max(80).optional(),
  reversible: z.boolean(),
  destructive: z.boolean().optional(),
  bulk: z.boolean().optional(),
  ambiguous: z.boolean().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

/**
 * Internal context controller for service-to-service communication.
 * These endpoints are protected by INTERNAL_SERVICE_KEY and should only be
 * accessible from within the internal network.
 */
@Controller('internal/context')
export class InternalContextController {
  private readonly logger = new Logger(InternalContextController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly contextRetrieval: ContextRetrievalService,
    private readonly embeddingService: EmbeddingService,
    private readonly memoryInjector: MemoryInjectorService,
    private readonly agentMemory: AgentMemoryRouterService,
    private readonly companyBrain: CompanyBrainService,
    private readonly contextPublisher: ContextPublisherService,
    private readonly participantContext: ParticipantContextService,
    @Inject(BEHAVIOR_LEARNING_SERVICE)
    private readonly behaviorLearning: BehaviorLearningWriter,
    private readonly folders: FoldersService,
    private readonly drizzle: DrizzleService,
  ) {}

  private validateInternalKey(internalKey: string | undefined): void {
    const expectedKey = this.configService.get('INTERNAL_SERVICE_KEY');

    if (!expectedKey) {
      this.logger.error('INTERNAL_SERVICE_KEY not configured');
      throw new HttpException(
        'Internal authentication not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    if (!internalKey || internalKey !== expectedKey) {
      this.logger.warn('Invalid internal service key provided');
      throw new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED);
    }
  }

  /**
   * POST /internal/context/user
   * Get user's contextual information for AI chat enrichment.
   * Returns recent meetings, pending tasks, recent decisions, and frequent topics.
   */
  @Post('user')
  @Public()
  async getUserContext(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetUserContextRequest,
  ): Promise<GetUserContextResponse> {
    this.validateInternalKey(internalKey);

    if (!body.userId || !body.organizationId) {
      throw new HttpException('userId and organizationId are required', HttpStatus.BAD_REQUEST);
    }

    try {
      const context = await this.contextRetrieval.getUserContext(body.userId, body.organizationId);

      this.logger.debug(
        `Retrieved user context: ${context.recentMeetings.length} meetings, ` +
          `${context.pendingTasks.length} tasks, ${context.recentDecisions.length} decisions`,
      );

      return {
        recentMeetings: context.recentMeetings.map((m) => ({
          id: m.id,
          title: m.title,
          summary: m.summary,
          startTime: m.startTime,
        })),
        pendingTasks: context.pendingTasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          priority: t.priority,
        })),
        recentDecisions: context.recentDecisions.map((d) => ({
          id: d.id,
          title: d.title,
          description: d.description,
          decisionType: d.decisionType,
        })),
        frequentTopics: context.frequentTopics.map((t) => ({
          id: t.id,
          name: t.name,
        })),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get user context: ${message}`);
      throw new HttpException('Failed to retrieve context', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * POST /internal/context/retrieve
   * Retrieve relevant context using semantic search + graph traversal.
   * Requires an embedding vector for similarity search.
   */
  @Post('retrieve')
  @Public()
  async retrieveContext(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: RetrieveContextRequest,
  ): Promise<RetrievedContext> {
    this.validateInternalKey(internalKey);

    if (!body.query || !body.embedding || !body.userId || !body.organizationId) {
      throw new HttpException(
        'query, embedding, userId, and organizationId are required',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!Array.isArray(body.embedding) || body.embedding.length !== 1536) {
      throw new HttpException('embedding must be an array of 1536 numbers', HttpStatus.BAD_REQUEST);
    }

    try {
      const context = await this.contextRetrieval.retrieveContext({
        query: body.query,
        embedding: body.embedding,
        userId: body.userId,
        organizationId: body.organizationId,
        maxResults: body.maxResults ?? 5,
      });

      this.logger.debug(
        `Retrieved context: ${context.meetings.length} meetings, ` +
          `${context.decisions.length} decisions, score: ${context.totalScore.toFixed(2)}`,
      );

      return context;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to retrieve context: ${message}`);
      throw new HttpException('Failed to retrieve context', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * POST /internal/context/suggestions
   * Get context for task suggestion generation.
   * Returns recent decisions, past suggestion outcomes, and user preferences.
   */
  @Post('suggestions')
  @Public()
  async getSuggestionContext(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetSuggestionContextRequest,
  ): Promise<GetSuggestionContextResponse> {
    this.validateInternalKey(internalKey);

    if (!body.userId || !body.organizationId || !body.meetingId) {
      throw new HttpException(
        'userId, organizationId, and meetingId are required',
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      const context = await this.contextRetrieval.getSuggestionContext(
        body.userId,
        body.organizationId,
        body.meetingId,
      );

      this.logger.debug(
        `Retrieved suggestion context: ${context.recentDecisions.length} decisions, ` +
          `${context.pastOutcomes.length} past outcomes`,
      );

      return {
        recentDecisions: context.recentDecisions.map((d) => ({
          id: d.id,
          title: d.title,
          description: d.description,
          decisionType: d.decisionType,
          madeAt: d.madeAt,
        })),
        pastSuggestionOutcomes: context.pastOutcomes.map((o) => ({
          type: o.suggestionType,
          title: o.suggestionTitle,
          outcome: o.action,
          modifications: o.modifications,
        })),
        userPreferences: context.userPreferences,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get suggestion context: ${message}`);
      throw new HttpException(
        'Failed to retrieve suggestion context',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * POST /internal/context/existing-decisions
   * Get existing decisions for deduplication during extraction.
   * Used by decision extractors to avoid creating duplicate decisions.
   */
  @Post('existing-decisions')
  @Public()
  async getExistingDecisions(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: GetExistingDecisionsRequest,
  ): Promise<GetExistingDecisionsResponse> {
    this.validateInternalKey(internalKey);

    if (!body.organizationId) {
      throw new HttpException('organizationId is required', HttpStatus.BAD_REQUEST);
    }

    try {
      const decisions = await this.contextRetrieval.getExistingDecisions(
        body.organizationId,
        body.timeWindowDays ?? 30,
        body.limit ?? 20,
      );

      this.logger.debug(`Retrieved ${decisions.length} existing decisions for deduplication`);

      return { decisions };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get existing decisions: ${message}`);
      throw new HttpException(
        'Failed to retrieve existing decisions',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * POST /internal/context/embed
   * Generate embeddings for given texts using text-embedding-3-large @ 1536 dims.
   * Results are cached permanently in Redis (same text = same embedding).
   */
  @Post('embed')
  @Public()
  async embed(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: EmbedRequest,
  ): Promise<EmbedResponse> {
    this.validateInternalKey(internalKey);

    if (!body.texts || !Array.isArray(body.texts) || body.texts.length === 0) {
      throw new HttpException('texts must be a non-empty array of strings', HttpStatus.BAD_REQUEST);
    }

    if (body.texts.length > 20) {
      throw new HttpException('Maximum 20 texts per request', HttpStatus.BAD_REQUEST);
    }

    if (!this.embeddingService.isAvailable()) {
      throw new HttpException('Embedding service not configured', HttpStatus.SERVICE_UNAVAILABLE);
    }

    try {
      const embeddings = await this.embeddingService.embedBatch(body.texts);

      this.logger.debug(`Generated ${embeddings.length} embeddings`);

      return { embeddings };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to generate embeddings: ${message}`);
      throw new HttpException('Failed to generate embeddings', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * POST /internal/context/memory
   * Inject organizational memory based on intent type.
   * Returns pre-formatted system prompt addendum + structured context.
   */
  /**
   * The user's folder instructions for what a chat is about. Chat backends add
   * them to the agent's prompt so it follows the guidance set on the folder.
   */
  @Post('folder-instructions')
  @Public()
  async getFolderInstructions(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { userId?: string; meetingId?: string; taskId?: string; eventId?: string },
  ): Promise<{ folders: FolderInstructions[] }> {
    this.validateInternalKey(internalKey);

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    const folders = await this.folders.getInstructionsForItems(body.userId, {
      meetingIds: body.meetingId ? [body.meetingId] : [],
      taskIds: body.taskId ? [body.taskId] : [],
      eventIds: body.eventId ? [body.eventId] : [],
    });
    return { folders };
  }

  /**
   * POST /internal/context/user-language
   * The language the user's app is set to, or null if they never saved one.
   * Meeting overviews and titles are written in it.
   */
  @Post('user-language')
  @Public()
  async getUserLanguage(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: { userId?: string },
  ): Promise<{ language: string | null }> {
    this.validateInternalKey(internalKey);

    if (!body.userId) {
      throw new HttpException('userId is required', HttpStatus.BAD_REQUEST);
    }

    const [row] = await this.drizzle.db
      .select({ appLanguage: userTable.appLanguage })
      .from(userTable)
      .where(eq(userTable.id, body.userId))
      .limit(1);
    return { language: row?.appLanguage ?? null };
  }

  @Post('memory')
  @Public()
  async getMemory(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: MemoryInjectionRequest,
  ): Promise<MemoryInjectionResponse> {
    this.validateInternalKey(internalKey);

    if (!body.userId || !body.organizationId || !body.intentType) {
      throw new HttpException(
        'userId, organizationId, and intentType are required',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!MEMORY_INTENTS.includes(body.intentType)) {
      throw new HttpException(`Unsupported intentType: ${body.intentType}`, HttpStatus.BAD_REQUEST);
    }

    if (body.purpose !== undefined && !MEMORY_READ_PURPOSES.includes(body.purpose)) {
      throw new HttpException(
        `Unsupported purpose: ${String(body.purpose)}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      const result = await this.memoryInjector.inject(body);

      this.logger.debug(
        `Memory injection for intent=${body.intentType}: confidence=${result.confidence.toFixed(2)}, sources=${result.sources.length}`,
      );

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to inject memory: ${message}`);
      throw new HttpException('Failed to inject memory', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /** Store durable user memories extracted from a completed agent conversation. */
  @Post('memory/store')
  @Public()
  async storeAgentMemories(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<{ success: true; stored: number }> {
    this.validateInternalKey(internalKey);

    const parsed = agentMemoryStoreSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    const hasTenantMismatch = parsed.data.memories.some(
      (memory) =>
        memory.userId !== parsed.data.userId ||
        memory.organizationId !== parsed.data.organizationId,
    );
    if (hasTenantMismatch) {
      throw new HttpException(
        'Memory userId and organizationId must match the request owner',
        HttpStatus.BAD_REQUEST,
      );
    }

    const stored = await this.agentMemory.store(parsed.data);
    return { success: true, stored };
  }

  /**
   * POST /internal/context/memory/search
   * Searches all of a user's memories (of this org or of none) by meaning,
   * closest first, at most 20; keyword search when embeddings are
   * unavailable. Doesn't count as using the memories.
   */
  @Post('memory/search')
  @Public()
  async searchMemories(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<MemorySearchResponse> {
    this.validateInternalKey(internalKey);

    const parsed = memorySearchSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    try {
      return await this.agentMemory.search(parsed.data);
    } catch (error) {
      // A summary only: query errors carry the query vector and memory text.
      this.logger.error(`Failed to search memories: ${safeErrorSummary(error)}`);
      throw new HttpException('Failed to search memories', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /** Forget the memories, and the graph's traces, from one chat the user deleted. */
  @Post('memory/forget-conversation')
  @Public()
  async forgetConversation(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<{ success: true; memories: number; traces: number }> {
    this.validateInternalKey(internalKey);

    const parsed = forgetConversationSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    try {
      const result = await this.agentMemory.forgetConversation(parsed.data);
      return { success: true, ...result };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to forget conversation: ${message}`);
      throw new HttpException('Failed to forget conversation', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /** Store or replace one approved, organization-scoped company-brain source. */
  @Post('company-brain/ingest')
  @Public()
  async ingestCompanyBrainSource(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);
    const parsed = companyBrainIngestSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    return this.companyBrain.ingest({
      ...parsed.data,
      sourceType: parsed.data.sourceType as CompanyBrainSourceType,
    });
  }

  /** Semantic/lexical search across approved company-brain sources. */
  @Post('company-brain/search')
  @Public()
  async searchCompanyBrain(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);
    const parsed = companyBrainSearchSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }
    return {
      results: await this.companyBrain.search(parsed.data),
    };
  }

  /** Read source metadata and a bounded page of source chunks. */
  @Post('company-brain/source')
  @Public()
  async getCompanyBrainSource(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);
    const parsed = companyBrainGetSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }
    const source = await this.companyBrain.getSource(parsed.data);
    if (!source) {
      throw new HttpException('Company brain source not found', HttpStatus.NOT_FOUND);
    }
    return source;
  }

  /** List source-level imports without returning transcript contents. */
  @Post('company-brain/sources')
  @Public()
  async listCompanyBrainSources(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);
    const parsed = companyBrainListSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }
    return {
      sources: await this.companyBrain.listSources(parsed.data),
    };
  }

  /** Remove an approved source after the meeting service's confirmation gate. */
  @Post('company-brain/remove')
  @Public()
  async removeCompanyBrainSource(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);
    const parsed = companyBrainRemoveSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }
    return this.companyBrain.removeSource(parsed.data);
  }

  /**
   * POST /internal/context/trust/outcome
   * Record canonical AI suggestion outcomes for trust scoring.
   */
  @Post('trust/outcome')
  @Public()
  async recordTrustOutcome(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);

    const parsed = recordTrustOutcomeSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    const { userId, organizationId, ...outcome } = parsed.data;
    return this.behaviorLearning.recordTrustOutcome(
      userId,
      organizationId,
      outcome as TrustOutcomeInput,
    );
  }

  /**
   * POST /internal/context/trust/evaluate
   * Evaluate whether a prepared service action may be auto-executed.
   */
  @Post('trust/evaluate')
  @Public()
  async evaluateTrust(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ) {
    this.validateInternalKey(internalKey);

    const parsed = evaluateTrustSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    const { userId, organizationId, ...input } = parsed.data;
    return this.behaviorLearning.evaluateAutonomy(
      userId,
      organizationId,
      input as TrustEvaluationInput,
    );
  }

  /**
   * POST /internal/context/auto-assign
   * Get team member assignment context for AI auto-assign.
   * Returns workload, task history, meeting participation, and decision counts per user.
   */
  @Post('auto-assign')
  @Public()
  async getAutoAssignContext(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: AutoAssignContextRequest,
  ): Promise<AutoAssignContextResponse> {
    this.validateInternalKey(internalKey);

    if (!body.organizationId || !body.taskTitle) {
      throw new HttpException('organizationId and taskTitle are required', HttpStatus.BAD_REQUEST);
    }

    try {
      // Generate embedding for task content (for future topic expertise scoring)
      const taskText = [body.taskTitle, body.taskDescription].filter(Boolean).join(' ');
      let taskEmbedding: number[] | null = null;

      if (this.embeddingService.isAvailable()) {
        try {
          const embeddings = await this.embeddingService.embedBatch([taskText]);
          taskEmbedding = embeddings[0] ?? null;
        } catch {
          this.logger.warn('Failed to generate task embedding for auto-assign');
        }
      }

      const memberContexts = await this.contextRetrieval.getAutoAssignContext(
        body.organizationId,
        taskEmbedding,
      );

      this.logger.debug(
        `Retrieved auto-assign context: ${memberContexts.length} members for org=${body.organizationId}`,
      );

      return { memberContexts };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get auto-assign context: ${message}`);
      throw new HttpException(
        'Failed to retrieve auto-assign context',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * POST /internal/context/suggestion-feedback
   * Record suggestion sent/skipped feedback for preference learning.
   * Creates Outcome nodes in the context graph with ruleId for per-rule tracking.
   */
  @Post('suggestion-feedback')
  @Public()
  async suggestionFeedback(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: SuggestionFeedbackRequest,
  ): Promise<{ success: boolean }> {
    this.validateInternalKey(internalKey);

    if (
      !body.suggestionId ||
      !body.organizationId ||
      !body.userId ||
      !body.action ||
      !body.ruleId
    ) {
      throw new HttpException(
        'suggestionId, organizationId, userId, action, and ruleId are required',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (body.action !== 'sent' && body.action !== 'skipped') {
      throw new HttpException('action must be "sent" or "skipped"', HttpStatus.BAD_REQUEST);
    }

    try {
      await this.contextPublisher.publishSuggestionFeedback({
        suggestionId: body.suggestionId,
        organizationId: body.organizationId,
        userId: body.userId,
        action: body.action,
        ruleId: body.ruleId,
        suggestionType: body.suggestionType,
        channelId: body.channelId,
      });

      this.logger.debug(
        `Published suggestion feedback: ${body.suggestionId} ${body.action} rule=${body.ruleId}`,
      );

      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to publish suggestion feedback: ${message}`);
      throw new HttpException(
        'Failed to record suggestion feedback',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * POST /internal/context/participants/upsert
   * Idempotently upsert meeting participants (internal + external) as Person
   * nodes keyed by normalized email, link to internal Users when the email
   * matches, and (when meetingId is given) create the participation edge.
   */
  @Post('participants/upsert')
  @Public()
  async upsertParticipants(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<UpsertParticipantsResult> {
    this.validateInternalKey(internalKey);

    const parsed = upsertParticipantsSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    try {
      const result = await this.participantContext.upsertParticipants(parsed.data);

      this.logger.debug(
        `Participant upsert: upserted=${result.upserted} linkedToUsers=${result.linkedToUsers} ` +
          `org=${parsed.data.organizationId}`,
      );

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to upsert participants: ${message}`);
      throw new HttpException('Failed to upsert participants', HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  /**
   * POST /internal/context/relationship
   * Return relationship context between the requesting user and each meeting
   * participant (shared meetings, joint decisions, open shared tasks, common
   * topics) plus the user's own recent context. Used to ground pre-meeting
   * briefings.
   */
  @Post('relationship')
  @Public()
  async getRelationshipContext(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<RelationshipContextResult> {
    this.validateInternalKey(internalKey);

    const parsed = relationshipContextSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    try {
      const result = await this.participantContext.getRelationshipContext(parsed.data);

      this.logger.debug(
        `Relationship context: participants=${result.participants.length} thin=${result.thin} ` +
          `org=${parsed.data.organizationId}`,
      );

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get relationship context: ${message}`);
      throw new HttpException(
        'Failed to retrieve relationship context',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * POST /internal/context/open-problems
   * Active blockers and open decision requests whose source meeting shares an
   * attendee email with the upcoming event.
   */
  @Post('open-problems')
  @Public()
  async getOpenProblems(
    @Headers('x-internal-key') internalKey: string | undefined,
    @Body() body: unknown,
  ): Promise<{ problems: OpenProblem[] }> {
    this.validateInternalKey(internalKey);

    const parsed = openProblemsSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpException(parsed.error.issues, HttpStatus.BAD_REQUEST);
    }

    const problems = await this.participantContext.getOpenProblemsForAttendees(parsed.data);
    return { problems };
  }
}
