import type {
  FeedbackSourceType,
  FeedbackProcessingStatus,
  ExtractedInsights,
} from '@/database/schema/feedback';

export interface UploadFeedbackInput {
  userId: string;
  organizationId: string;
  sourceType: FeedbackSourceType;
  title: string;
  content: string;
  files?: Array<{
    buffer: Buffer;
    originalname: string;
    mimetype: string;
  }>;
  metadata?: {
    sourceId?: string;
    sourceUrl?: string;
    submittedByEmail?: string;
    submittedByName?: string;
    voteCount?: number;
    externalMetadata?: Record<string, unknown>;
  };
}

export interface SyncFeedbackInput {
  organizationId: string;
  sourceType: FeedbackSourceType;
  sourceId: string;
  title: string;
  content: string;
  sourceUrl?: string;
  voteCount?: number;
  submittedAt?: Date;
  submittedByEmail?: string;
  submittedByName?: string;
  externalMetadata?: Record<string, unknown>;
}

export interface ListFeedbackInput {
  organizationId: string;
  sourceType?: FeedbackSourceType;
  status?: FeedbackProcessingStatus;
  limit?: number;
  offset?: number;
  search?: string;
}

export interface FeedbackResponse {
  id: string;
  sourceType: FeedbackSourceType;
  sourceId: string | null;
  sourceUrl: string | null;
  title: string;
  content: string;
  fileUrls: string[] | null;
  submittedAt: Date | null;
  submittedByEmail: string | null;
  submittedByName: string | null;
  voteCount: number | null;
  processingStatus: FeedbackProcessingStatus;
  processedAt: Date | null;
  extractedInsights: ExtractedInsights | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FeedbackListResponse {
  feedback: FeedbackResponse[];
  total: number;
  limit: number;
  offset: number;
}

export function formatFeedbackResponse(feedback: {
  id: string;
  sourceType: string;
  sourceId: string | null;
  sourceUrl: string | null;
  title: string;
  content: string;
  fileUrls: string[] | null;
  submittedAt: Date | null;
  submittedByEmail: string | null;
  submittedByName: string | null;
  voteCount: number | null;
  processingStatus: string;
  processedAt: Date | null;
  extractedInsights: ExtractedInsights | null;
  createdAt: Date;
  updatedAt: Date;
}): FeedbackResponse {
  return {
    id: feedback.id,
    sourceType: feedback.sourceType as FeedbackSourceType,
    sourceId: feedback.sourceId,
    sourceUrl: feedback.sourceUrl,
    title: feedback.title,
    content: feedback.content,
    fileUrls: feedback.fileUrls,
    submittedAt: feedback.submittedAt,
    submittedByEmail: feedback.submittedByEmail,
    submittedByName: feedback.submittedByName,
    voteCount: feedback.voteCount,
    processingStatus: feedback.processingStatus as FeedbackProcessingStatus,
    processedAt: feedback.processedAt,
    extractedInsights: feedback.extractedInsights,
    createdAt: feedback.createdAt,
    updatedAt: feedback.updatedAt,
  };
}
