import type {
  ProductInsightType,
  TrendDirection,
  EffortEstimate,
} from '@/database/schema/product-insights';

export interface InsightsQueryInput {
  organizationId: string;
  insightType?: ProductInsightType;
  category?: string;
  timeRange?: 'week' | 'month' | 'quarter' | 'all';
  limit?: number;
  offset?: number;
}

export interface InsightResponse {
  id: string;
  insightType: ProductInsightType;
  category: string | null;
  title: string;
  description: string | null;
  summary: string | null;
  frequency: number;
  uniqueUsers: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  trend: TrendDirection | null;
  trendScore: number | null;
  impactScore: number | null;
  effortEstimate: EffortEstimate | null;
  relatedFeedbackIds: string[] | null;
  sourceQuotes: Array<{
    text: string;
    feedbackId: string;
    sourceType: string;
  }> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InsightsListResponse {
  insights: InsightResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface DashboardResponse {
  painPoints: {
    total: number;
    topItems: InsightResponse[];
    trending: InsightResponse[];
  };
  featureRequests: {
    total: number;
    topItems: InsightResponse[];
    trending: InsightResponse[];
  };
  themes: Array<{
    name: string;
    frequency: number;
    trend: TrendDirection | null;
  }>;
  sentiment: {
    positive: number;
    neutral: number;
    negative: number;
    averageScore: number;
  };
  summary: {
    totalFeedback: number;
    processedFeedback: number;
    totalInsights: number;
    lastProcessedAt: Date | null;
  };
}

export interface TrendResponse {
  period: string;
  theme: string;
  frequency: number;
  change: number;
  changePercent: number;
  trend: TrendDirection;
}

export function formatInsightResponse(insight: {
  id: string;
  insightType: string;
  category: string | null;
  title: string;
  description: string | null;
  summary: string | null;
  frequency: number;
  uniqueUsers: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  trend: string | null;
  trendScore: number | null;
  impactScore: number | null;
  effortEstimate: string | null;
  relatedFeedbackIds: string[] | null;
  sourceQuotes: Array<{
    text: string;
    feedbackId: string;
    sourceType: string;
  }> | null;
  createdAt: Date;
  updatedAt: Date;
}): InsightResponse {
  return {
    id: insight.id,
    insightType: insight.insightType as ProductInsightType,
    category: insight.category,
    title: insight.title,
    description: insight.description,
    summary: insight.summary,
    frequency: insight.frequency,
    uniqueUsers: insight.uniqueUsers,
    firstSeenAt: insight.firstSeenAt,
    lastSeenAt: insight.lastSeenAt,
    trend: insight.trend as TrendDirection | null,
    trendScore: insight.trendScore,
    impactScore: insight.impactScore,
    effortEstimate: insight.effortEstimate as EffortEstimate | null,
    relatedFeedbackIds: insight.relatedFeedbackIds,
    sourceQuotes: insight.sourceQuotes,
    createdAt: insight.createdAt,
    updatedAt: insight.updatedAt,
  };
}
