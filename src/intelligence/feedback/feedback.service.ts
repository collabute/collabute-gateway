import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { eq, and, desc, sql, ilike, or, inArray } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { feedbackItems } from '@/database/schema';
import { FeedbackAiService } from '@/intelligence/ai/feedback-ai.service';
import { FileStorageService } from '@/core/storage/file-storage.service';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { ContextPublisherService } from '@/intelligence/context-graph/services/context-publisher.service';
import { GraphDbService, graphInt } from '@/intelligence/context-graph/graph-db.service';
import type {
  UploadFeedbackInput,
  SyncFeedbackInput,
  ListFeedbackInput,
  FeedbackResponse,
  FeedbackListResponse,
} from './feedback.types';
import { formatFeedbackResponse } from './feedback.types';

@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly feedbackAiService: FeedbackAiService,
    private readonly fileStorage: FileStorageService,
    private readonly inngest: InngestService,
    private readonly contextPublisher: ContextPublisherService,
    private readonly graphDb: GraphDbService,
  ) {}

  /**
   * Upload new feedback with optional file attachments
   */
  async uploadFeedback(input: UploadFeedbackInput): Promise<FeedbackResponse> {
    const db = this.drizzle.db;

    // Upload files to S3 and get URLs
    const fileUrls: string[] = [];
    const fileTypes: string[] = [];

    if (input.files?.length && this.fileStorage.isEnabled()) {
      this.logger.debug(`Uploading ${input.files.length} files`);

      // Create a temporary feedback ID for file storage
      const tempId = `temp-${Date.now()}`;

      for (const file of input.files) {
        try {
          const stored = await this.fileStorage.uploadFeedbackFile(input.organizationId, tempId, {
            buffer: file.buffer,
            originalname: file.originalname,
            mimetype: file.mimetype,
          });
          fileUrls.push(stored.publicUrl || stored.storageUrl);
          fileTypes.push(file.mimetype);
        } catch (error) {
          this.logger.warn(`Failed to upload file ${file.originalname}: ${error}`);
        }
      }
    } else if (input.files?.length) {
      // File storage not configured - just track mime types
      this.logger.warn('File storage not configured - files will not be uploaded');
      input.files.forEach((f) => {
        fileTypes.push(f.mimetype);
      });
    }

    const [feedback] = await db
      .insert(feedbackItems)
      .values({
        sourceType: input.sourceType,
        title: input.title,
        content: input.content,
        rawContent: input.content,
        fileUrls: fileUrls.length > 0 ? fileUrls : null,
        fileTypes: fileTypes.length > 0 ? fileTypes : null,
        submittedByUserId: input.userId,
        submittedByEmail: input.metadata?.submittedByEmail,
        submittedByName: input.metadata?.submittedByName,
        sourceId: input.metadata?.sourceId,
        sourceUrl: input.metadata?.sourceUrl,
        voteCount: input.metadata?.voteCount,
        externalMetadata: input.metadata?.externalMetadata,
        organizationId: input.organizationId,
        processingStatus: 'pending',
        submittedAt: new Date(),
      })
      .returning();

    this.logger.log(
      `Created feedback ${feedback.id} for org ${input.organizationId}: ${input.title}`,
    );

    // Trigger async processing via Inngest
    try {
      await this.inngest.send({
        name: 'feedback/process',
        data: { feedbackId: feedback.id, organizationId: input.organizationId },
      });
    } catch (error) {
      this.logger.warn(`Failed to trigger Inngest workflow: ${error}`);
      // Continue anyway - processing can be triggered manually later
    }

    return formatFeedbackResponse(feedback);
  }

  /**
   * Sync feedback from external integration
   */
  async syncFeedback(input: SyncFeedbackInput): Promise<FeedbackResponse> {
    const db = this.drizzle.db;

    // Check if feedback already exists
    const existing = await db.query.feedbackItems.findFirst({
      where: and(
        eq(feedbackItems.organizationId, input.organizationId),
        eq(feedbackItems.sourceId, input.sourceId),
      ),
    });

    if (existing) {
      // Update existing feedback
      const [updated] = await db
        .update(feedbackItems)
        .set({
          title: input.title,
          content: input.content,
          rawContent: input.content,
          voteCount: input.voteCount,
          externalMetadata: input.externalMetadata,
          processingStatus: 'pending', // Re-process on update
        })
        .where(eq(feedbackItems.id, existing.id))
        .returning();

      this.logger.log(`Updated synced feedback ${updated.id}`);
      return formatFeedbackResponse(updated);
    }

    // Create new feedback
    const [feedback] = await db
      .insert(feedbackItems)
      .values({
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceUrl: input.sourceUrl,
        title: input.title,
        content: input.content,
        rawContent: input.content,
        voteCount: input.voteCount,
        submittedAt: input.submittedAt ?? new Date(),
        submittedByEmail: input.submittedByEmail,
        submittedByName: input.submittedByName,
        externalMetadata: input.externalMetadata,
        organizationId: input.organizationId,
        processingStatus: 'pending',
      })
      .returning();

    this.logger.log(`Created synced feedback ${feedback.id}`);
    return formatFeedbackResponse(feedback);
  }

  /**
   * List feedback with filtering
   */
  async listFeedback(input: ListFeedbackInput): Promise<FeedbackListResponse> {
    const db = this.drizzle.db;
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;

    const conditions = [eq(feedbackItems.organizationId, input.organizationId)];

    if (input.sourceType) {
      conditions.push(eq(feedbackItems.sourceType, input.sourceType));
    }

    if (input.status) {
      conditions.push(eq(feedbackItems.processingStatus, input.status));
    }

    if (input.search) {
      conditions.push(
        or(
          ilike(feedbackItems.title, `%${input.search}%`),
          ilike(feedbackItems.content, `%${input.search}%`),
        )!,
      );
    }

    const [feedbackList, countResult] = await Promise.all([
      db
        .select()
        .from(feedbackItems)
        .where(and(...conditions))
        .orderBy(desc(feedbackItems.createdAt))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(feedbackItems)
        .where(and(...conditions)),
    ]);

    return {
      feedback: feedbackList.map(formatFeedbackResponse),
      total: countResult[0]?.count ?? 0,
      limit,
      offset,
    };
  }

  /**
   * Get single feedback by ID
   */
  async getFeedback(feedbackId: string, organizationId: string): Promise<FeedbackResponse> {
    const db = this.drizzle.db;

    const feedback = await db.query.feedbackItems.findFirst({
      where: and(
        eq(feedbackItems.id, feedbackId),
        eq(feedbackItems.organizationId, organizationId),
      ),
    });

    if (!feedback) {
      throw new NotFoundException(`Feedback ${feedbackId} not found`);
    }

    return formatFeedbackResponse(feedback);
  }

  /**
   * Process feedback with AI to extract insights
   */
  async processFeedback(feedbackId: string): Promise<FeedbackResponse> {
    const db = this.drizzle.db;

    const feedback = await db.query.feedbackItems.findFirst({
      where: eq(feedbackItems.id, feedbackId),
    });

    if (!feedback) {
      throw new NotFoundException(`Feedback ${feedbackId} not found`);
    }

    // Update status to processing
    await db
      .update(feedbackItems)
      .set({ processingStatus: 'processing' })
      .where(eq(feedbackItems.id, feedbackId));

    try {
      // Extract text from files if needed
      let fullText = feedback.content;

      // If files exist, extract text from them
      if (feedback.fileUrls && feedback.fileUrls.length > 0 && feedback.fileTypes) {
        const extractedTexts: string[] = [];

        for (let i = 0; i < feedback.fileUrls.length; i++) {
          const fileUrl = feedback.fileUrls[i];
          const mimeType = feedback.fileTypes[i];

          try {
            // Download file from S3/storage
            const fileResponse = await fetch(fileUrl);
            if (!fileResponse.ok) {
              this.logger.warn(`Failed to download file ${fileUrl}`);
              continue;
            }

            const fileBuffer = Buffer.from(await fileResponse.arrayBuffer());

            // Extract text based on file type
            let extractedText = '';

            if (mimeType.startsWith('text/')) {
              // Plain text files
              extractedText = fileBuffer.toString('utf-8');
            } else if (mimeType === 'application/pdf') {
              // PDF files - would need pdf-parse library
              this.logger.warn('PDF text extraction not yet implemented - install pdf-parse');
              extractedText = ''; // Placeholder
            } else if (
              mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            ) {
              // DOCX files - would need mammoth library
              this.logger.warn('DOCX text extraction not yet implemented - install mammoth');
              extractedText = ''; // Placeholder
            } else if (mimeType.startsWith('audio/')) {
              // Audio files - would need to call meeting service transcription
              this.logger.warn('Audio transcription not yet implemented - call meeting service');
              extractedText = ''; // Placeholder
            }

            if (extractedText) {
              extractedTexts.push(extractedText);
            }
          } catch (error) {
            this.logger.warn(`Failed to extract text from file ${fileUrl}: ${error}`);
          }
        }

        if (extractedTexts.length > 0) {
          fullText += '\n\n' + extractedTexts.join('\n\n');
        }
      }

      // AI processing
      const insights = await this.feedbackAiService.extractInsights({
        text: fullText,
        sourceType: feedback.sourceType,
        organizationId: feedback.organizationId,
      });

      // Generate embedding
      let embedding: number[] | null = null;
      try {
        embedding = await this.feedbackAiService.generateEmbedding(fullText);
      } catch (error) {
        this.logger.warn(`Failed to generate embedding: ${error}`);
      }

      // Update feedback with insights
      const [updated] = await db
        .update(feedbackItems)
        .set({
          extractedInsights: insights,
          embedding,
          processingStatus: 'completed',
          processedAt: new Date(),
        })
        .where(eq(feedbackItems.id, feedbackId))
        .returning();

      this.logger.log(`Processed feedback ${feedbackId}`);

      // Publish to context graph (embedding for graph vector search)
      try {
        await this.contextPublisher.publishFeedbackProcessed({
          feedbackId: feedback.id,
          organizationId: feedback.organizationId,
          sourceType: feedback.sourceType,
          title: feedback.title,
          extractedInsights: {
            painPointCount: insights.painPoints?.length || 0,
            featureRequestCount: insights.featureRequests?.length || 0,
            themes: insights.themes?.map((t) => t.name) || [],
            sentiment: insights.sentiment?.overall || 'neutral',
          },
          submittedByEmail: feedback.submittedByEmail ?? undefined,
          embedding: embedding ?? undefined,
        });
      } catch (error) {
        this.logger.warn(`Failed to publish to context graph: ${error}`);
      }

      // Trigger insight aggregation
      try {
        await this.inngest.send({
          name: 'insights/aggregate',
          data: { feedbackId: feedback.id, organizationId: feedback.organizationId },
        });
      } catch (error) {
        this.logger.warn(`Failed to trigger insight aggregation: ${error}`);
      }

      return formatFeedbackResponse(updated);
    } catch (error) {
      // Mark as failed
      await db
        .update(feedbackItems)
        .set({
          processingStatus: 'failed',
          processingError: error instanceof Error ? error.message : String(error),
        })
        .where(eq(feedbackItems.id, feedbackId));

      this.logger.error(`Failed to process feedback ${feedbackId}`, error);
      throw error;
    }
  }

  /**
   * Re-process feedback (for retrying failed processing)
   */
  async reprocessFeedback(feedbackId: string, organizationId: string): Promise<FeedbackResponse> {
    const db = this.drizzle.db;

    const feedback = await db.query.feedbackItems.findFirst({
      where: and(
        eq(feedbackItems.id, feedbackId),
        eq(feedbackItems.organizationId, organizationId),
      ),
    });

    if (!feedback) {
      throw new NotFoundException(`Feedback ${feedbackId} not found`);
    }

    // Reset status and trigger processing
    await db
      .update(feedbackItems)
      .set({
        processingStatus: 'pending',
        processingError: null,
      })
      .where(eq(feedbackItems.id, feedbackId));

    // Trigger async processing via Inngest
    try {
      await this.inngest.send({
        name: 'feedback/process',
        data: { feedbackId, organizationId },
      });
    } catch (error) {
      this.logger.warn(`Failed to trigger Inngest workflow: ${error}`);
      // Fall back to synchronous processing
      return this.processFeedback(feedbackId);
    }

    // Return the feedback with pending status (will be processed async)
    const updatedFeedback = await db.query.feedbackItems.findFirst({
      where: eq(feedbackItems.id, feedbackId),
    });

    if (!updatedFeedback) {
      throw new NotFoundException(`Feedback ${feedbackId} not found`);
    }

    return formatFeedbackResponse(updatedFeedback);
  }

  /**
   * Search feedback semantically (using the context graph vector index)
   */
  async searchFeedback(
    organizationId: string,
    query: string,
    options: {
      sourceType?: string;
      limit?: number;
    } = {},
  ): Promise<FeedbackListResponse> {
    let queryEmbedding: number[];
    try {
      queryEmbedding = await this.feedbackAiService.generateEmbedding(query);
    } catch (_error) {
      this.logger.warn('Failed to generate query embedding, falling back to text search');
      return this.listFeedback({
        organizationId,
        sourceType: options.sourceType as
          | import('@/database/schema/feedback').FeedbackSourceType
          | undefined,
        search: query,
        limit: options.limit,
      });
    }

    const limit = options.limit ?? 20;

    if (!this.graphDb.isAvailable()) {
      this.logger.warn('Context graph not available, falling back to text search');
      return this.listFeedback({
        organizationId,
        sourceType: options.sourceType as
          | import('@/database/schema/feedback').FeedbackSourceType
          | undefined,
        search: query,
        limit,
      });
    }

    try {
      const k = Math.min(limit * 2, 40);
      const sourceTypeFilter = options.sourceType != null ? ' AND f.sourceType = $sourceType' : '';
      const result = await this.graphDb.runQuery(
        `
        ${this.graphDb.vectorSearchClause('feedback_embedding', 'f', 'score')}
        WHERE f.organizationId = $orgId${sourceTypeFilter}
        RETURN f.id AS id
        ORDER BY score DESC
        LIMIT $limit
        `,
        {
          embedding: queryEmbedding,
          orgId: organizationId,
          k: graphInt(k),
          limit: graphInt(limit),
          ...(options.sourceType != null && { sourceType: options.sourceType }),
        },
      );

      const ids = result.records.map((r) => r.get('id') as string);
      if (ids.length === 0) {
        return { feedback: [], total: 0, limit, offset: 0 };
      }

      const db = this.drizzle.db;
      const feedbackList = await db
        .select()
        .from(feedbackItems)
        .where(
          and(eq(feedbackItems.organizationId, organizationId), inArray(feedbackItems.id, ids)),
        );

      const orderMap = new Map(ids.map((id, i) => [id, i]));
      feedbackList.sort((a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99));

      return {
        feedback: feedbackList.map(formatFeedbackResponse),
        total: feedbackList.length,
        limit,
        offset: 0,
      };
    } catch (error) {
      this.logger.warn('Context graph vector search failed, falling back to text search', error);
      return this.listFeedback({
        organizationId,
        sourceType: options.sourceType as
          | import('@/database/schema/feedback').FeedbackSourceType
          | undefined,
        search: query,
        limit,
      });
    }
  }
}
