import { Injectable, Logger } from '@nestjs/common';
import { generateText, Output } from 'ai';
import type { FlexibleSchema } from 'ai';
import { z } from 'zod';
import { VercelAiService } from './vercel-ai.service';
import type { ProductInsight, FeedbackItem } from '@/database/schema';
import type {
  RecommendationType,
  RecommendationPriority,
  RecommendationEffort,
  SupportingQuote,
} from '@/database/schema/build-recommendations';
import { RECOMMENDATION_MODEL } from './model-constants';
import { mergeBedrockGatewayProviderOptions } from './ai-gateway-provider';

// Zod schema for structured AI output
const RecommendationSchema = z.object({
  title: z.string(),
  description: z.string(),
  rationale: z.string(),
  recommendationType: z.enum(['feature', 'improvement', 'fix', 'integration']),
  priority: z.enum(['critical', 'high', 'medium', 'low']),
  demandScore: z.number().min(0).max(1),
  impactScore: z.number().min(0).max(1),
  effortEstimate: z.enum(['small', 'medium', 'large', 'xlarge']),
  supportingFeedbackIds: z.array(z.string()),
  supportingInsightIds: z.array(z.string()),
  userQuotes: z.array(
    z.object({
      text: z.string(),
      source: z.string(),
    }),
  ),
  dependencies: z
    .array(
      z.object({
        recommendationId: z.string(),
        type: z.enum(['blocks', 'enables']),
      }),
    )
    .optional(),
});

const RecommendationsArraySchema = z.array(RecommendationSchema);

export interface GeneratedRecommendation {
  title: string;
  description: string;
  rationale: string;
  recommendationType: RecommendationType;
  priority: RecommendationPriority;
  demandScore: number;
  impactScore: number;
  effortEstimate: RecommendationEffort;
  supportingFeedbackIds: string[];
  supportingInsightIds: string[];
  userQuotes: SupportingQuote[];
  dependencies?: Array<{ recommendationId: string; type: 'blocks' | 'enables' }>;
  overallScore?: number;
}

export interface GenerateRecommendationsDto {
  insights: ProductInsight[];
  feedback: FeedbackItem[];
  organizationId: string;
  existingRecommendations?: Array<{ title: string; status: string }>;
}

@Injectable()
export class RecommendationsAiService {
  private readonly logger = new Logger(RecommendationsAiService.name);

  constructor(private readonly aiService: VercelAiService) {}

  isAvailable(): boolean {
    return this.aiService.isAvailable();
  }

  async generateRecommendations(
    dto: GenerateRecommendationsDto,
  ): Promise<GeneratedRecommendation[]> {
    if (!this.aiService.getGateway()) {
      this.logger.warn('AI service not available');
      return [];
    }

    const systemPrompt = this.buildRecommendationSystemPrompt();
    const userPrompt = this.buildRecommendationUserPrompt(dto);

    try {
      const { output } = await generateText({
        model: await this.aiService.getLanguageModel(RECOMMENDATION_MODEL, {
          traceId: `recommendations_${dto.organizationId}_${Date.now()}`,
          groups: { organization: dto.organizationId },
          privacyMode: true,
          properties: {
            aiSurface: 'gateway-recommendations',
            insightsCount: dto.insights.length,
            feedbackCount: dto.feedback.length,
          },
        }),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        allowSystemInMessages: true,
        // Shallow `unknown` instantiation avoids the deep generic recursion
        // limit; the result is validated with Zod (`safeParse`) below.
        output: Output.array<unknown>({
          element: RecommendationSchema as unknown as FlexibleSchema<unknown>,
        }),
        temperature: 0.4,
        providerOptions: mergeBedrockGatewayProviderOptions(),
      });

      if (!output) {
        this.logger.warn('AI did not return structured output');
        return [];
      }

      // Validate output against schema
      const validationResult = RecommendationsArraySchema.safeParse(output);
      if (!validationResult.success) {
        this.logger.error('AI output validation failed', validationResult.error);
        return [];
      }

      // Calculate overall scores
      return validationResult.data.map((rec) => {
        // Type assertion: Zod-validated data matches GeneratedRecommendation structure
        const baseRec = rec as Omit<GeneratedRecommendation, 'overallScore'>;
        const recommendation: GeneratedRecommendation = {
          ...baseRec,
          overallScore: this.calculateOverallScore(baseRec as GeneratedRecommendation),
        };
        return recommendation;
      });
    } catch (error) {
      this.logger.error('Failed to generate recommendations', error);
      return [];
    }
  }

  private buildRecommendationSystemPrompt(): string {
    return `You are Collabute's enterprise product strategy copilot that analyzes user feedback, pain points, and feature requests to recommend what to build next.

## Your Role
You help product managers prioritize what to build by:
1. Identifying high-impact opportunities from user feedback
2. Scoring recommendations based on demand, impact, and effort
3. Providing clear rationale for each recommendation
4. Identifying dependencies between recommendations

## Scoring Guidelines

### Demand Score (0-1)
- 0.9-1.0: Mentioned by many users, high vote counts, recurring theme
- 0.6-0.8: Mentioned by several users, clear pattern
- 0.3-0.5: Mentioned by a few users, some interest
- 0.0-0.2: Single mention, low demand

### Impact Score (0-1)
- 0.9-1.0: Blocks core workflows, affects many users, high severity pain point
- 0.6-0.8: Significant improvement, affects some users, medium severity
- 0.3-0.5: Nice improvement, affects few users, low severity
- 0.0-0.2: Marginal benefit

### Effort Estimate
- small: < 1 week, simple change
- medium: 1-3 weeks, moderate complexity
- large: 3-8 weeks, significant work
- xlarge: 8+ weeks, major feature

### Priority
- critical: High demand + high impact + blocks users
- high: High demand OR high impact
- medium: Moderate demand and impact
- low: Low demand or impact

## Output Format
Return a JSON array of recommendations:
[
  {
    "title": "Clear, actionable recommendation title",
    "description": "What to build and why",
    "rationale": "Detailed explanation of why this should be prioritized",
    "recommendationType": "feature" | "improvement" | "fix" | "integration",
    "priority": "critical" | "high" | "medium" | "low",
    "demandScore": 0.0-1.0,
    "impactScore": 0.0-1.0,
    "effortEstimate": "small" | "medium" | "large" | "xlarge",
    "supportingFeedbackIds": ["id1", "id2"],
    "supportingInsightIds": ["id1", "id2"],
    "userQuotes": [
      {"text": "quote", "source": "feedback source"}
    ],
    "dependencies": [
      {"recommendationId": "other-rec-id", "type": "blocks" | "enables"}
    ]
  }
]

## Guidelines
- Focus on actionable recommendations, not vague ideas
- Prioritize items with clear user demand signals
- Consider effort vs. impact trade-offs
- Group related feedback into single recommendations when appropriate
- Identify quick wins (high impact, low effort)
- Flag dependencies between recommendations
- Provide specific user quotes as evidence
- Write title, description, and rationale in polished, executive-ready language
- Do not mention confidence scores, internal scoring formulas, or model reasoning inside the text fields because those signals are already captured separately`;
  }

  private buildRecommendationUserPrompt(dto: GenerateRecommendationsDto): string {
    let prompt = `## Product Insights Summary\n\n`;

    // Group insights by type
    const painPoints = dto.insights.filter((i) => i.insightType === 'pain_point');
    const featureRequests = dto.insights.filter((i) => i.insightType === 'feature_request');

    prompt += `### Top Pain Points (${painPoints.length})\n`;
    painPoints.slice(0, 10).forEach((pp, i) => {
      prompt += `${i + 1}. ${pp.title} (frequency: ${pp.frequency}, impact: ${pp.impactScore ?? 'N/A'}, ID: ${pp.id})\n`;
      if (pp.description) prompt += `   ${pp.description}\n`;
    });

    prompt += `\n### Top Feature Requests (${featureRequests.length})\n`;
    featureRequests.slice(0, 10).forEach((fr, i) => {
      prompt += `${i + 1}. ${fr.title} (frequency: ${fr.frequency}, impact: ${fr.impactScore ?? 'N/A'}, ID: ${fr.id})\n`;
      if (fr.description) prompt += `   ${fr.description}\n`;
    });

    prompt += `\n## Recent Feedback Items (${dto.feedback.length})\n`;
    dto.feedback.slice(0, 20).forEach((fb, i) => {
      prompt += `${i + 1}. [${fb.sourceType}] ${fb.title} (ID: ${fb.id})\n`;
      const insights = fb.extractedInsights;
      if (insights?.painPoints?.length) {
        prompt += `   Pain Points: ${insights.painPoints.map((p) => p.text).join(', ')}\n`;
      }
      if (insights?.featureRequests?.length) {
        prompt += `   Feature Requests: ${insights.featureRequests.map((f) => f.text).join(', ')}\n`;
      }
    });

    if (dto.existingRecommendations?.length) {
      prompt += `\n## Existing Recommendations\n`;
      dto.existingRecommendations.forEach((rec, i) => {
        prompt += `${i + 1}. ${rec.title} (${rec.status})\n`;
      });
      prompt += `\nDon't duplicate existing recommendations. Update or enhance them if needed.\n`;
    }

    prompt += `\nGenerate 5-10 prioritized recommendations based on this data. Focus on high-impact, high-demand items first.`;

    return prompt;
  }

  private calculateOverallScore(rec: GeneratedRecommendation): number {
    const weights = {
      demand: 0.35,
      impact: 0.4,
      effort: 0.25,
    };

    const effortScore: Record<RecommendationEffort, number> = {
      small: 1.0,
      medium: 0.7,
      large: 0.4,
      xlarge: 0.1,
    };

    return (
      rec.demandScore * weights.demand +
      rec.impactScore * weights.impact +
      (effortScore[rec.effortEstimate] || 0.5) * weights.effort
    );
  }
}
