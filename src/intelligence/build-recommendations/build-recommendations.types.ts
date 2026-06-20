import type {
  RecommendationType,
  RecommendationPriority,
  RecommendationStatus,
  RecommendationEffort,
  SupportingQuote,
  RecommendationDependency,
} from '@/database/schema/build-recommendations';

export interface RecommendationsQueryInput {
  organizationId: string;
  status?: RecommendationStatus;
  priority?: RecommendationPriority;
  limit?: number;
  offset?: number;
}

export interface RecommendationResponse {
  id: string;
  title: string;
  description: string;
  rationale: string | null;
  demandScore: number;
  impactScore: number;
  effortScore: number;
  strategicScore: number | null;
  overallScore: number;
  recommendationType: RecommendationType;
  priority: RecommendationPriority;
  effortEstimate: RecommendationEffort | null;
  supportingFeedbackIds: string[] | null;
  supportingInsightIds: string[] | null;
  userQuotes: SupportingQuote[] | null;
  voteCount: number | null;
  dependencies: RecommendationDependency[] | null;
  status: RecommendationStatus;
  approvedAt: Date | null;
  relatedTaskId: string | null;
  roadmapQuarter: string | null;
  generationBatchId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecommendationsListResponse {
  recommendations: RecommendationResponse[];
  total: number;
  limit: number;
  offset: number;
}

export function formatRecommendationResponse(recommendation: {
  id: string;
  title: string;
  description: string;
  rationale: string | null;
  demandScore: number;
  impactScore: number;
  effortScore: number;
  strategicScore: number | null;
  overallScore: number;
  recommendationType: string;
  priority: string;
  effortEstimate: string | null;
  supportingFeedbackIds: string[] | null;
  supportingInsightIds: string[] | null;
  userQuotes: SupportingQuote[] | null;
  voteCount: number | null;
  dependencies: RecommendationDependency[] | null;
  status: string;
  approvedAt: Date | null;
  relatedTaskId: string | null;
  roadmapQuarter: string | null;
  generationBatchId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): RecommendationResponse {
  return {
    id: recommendation.id,
    title: recommendation.title,
    description: recommendation.description,
    rationale: recommendation.rationale,
    demandScore: recommendation.demandScore,
    impactScore: recommendation.impactScore,
    effortScore: recommendation.effortScore,
    strategicScore: recommendation.strategicScore,
    overallScore: recommendation.overallScore,
    recommendationType: recommendation.recommendationType as RecommendationType,
    priority: recommendation.priority as RecommendationPriority,
    effortEstimate: recommendation.effortEstimate as RecommendationEffort | null,
    supportingFeedbackIds: recommendation.supportingFeedbackIds,
    supportingInsightIds: recommendation.supportingInsightIds,
    userQuotes: recommendation.userQuotes,
    voteCount: recommendation.voteCount,
    dependencies: recommendation.dependencies,
    status: recommendation.status as RecommendationStatus,
    approvedAt: recommendation.approvedAt,
    relatedTaskId: recommendation.relatedTaskId,
    roadmapQuarter: recommendation.roadmapQuarter,
    generationBatchId: recommendation.generationBatchId,
    createdAt: recommendation.createdAt,
    updatedAt: recommendation.updatedAt,
  };
}
