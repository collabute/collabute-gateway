import { Injectable, Logger } from '@nestjs/common';
import { generateText, Output } from 'ai';
import type { FlexibleSchema } from 'ai';
import { z } from 'zod';
import { VercelAiService } from './vercel-ai.service';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import type { ExtractedInsights } from '@/database/schema/feedback';
import { FEEDBACK_EXTRACTION_MODEL } from './model-constants';
import { mergeBedrockGatewayProviderOptions } from './ai-gateway-provider';

// Zod schema for structured AI output
const ExtractedInsightsSchema = z.object({
  painPoints: z.array(
    z.object({
      text: z.string(),
      severity: z.enum(['low', 'medium', 'high']),
      confidence: z.number().min(0).max(1),
      context: z.string(),
    }),
  ),
  featureRequests: z.array(
    z.object({
      text: z.string(),
      priority: z.enum(['low', 'medium', 'high']),
      confidence: z.number().min(0).max(1),
      context: z.string(),
      userImpact: z.string().optional(),
    }),
  ),
  userQuotes: z.array(
    z.object({
      text: z.string(),
      sentiment: z.enum(['positive', 'neutral', 'negative']),
      context: z.string(),
      category: z.string().optional(),
    }),
  ),
  themes: z.array(
    z.object({
      name: z.string(),
      confidence: z.number().min(0).max(1),
      relatedTopics: z.array(z.string()).optional(),
    }),
  ),
  sentiment: z.object({
    overall: z.enum(['positive', 'neutral', 'negative']),
    score: z.number().min(-1).max(1),
  }),
});

export interface ExtractInsightsDto {
  text: string;
  sourceType: string;
  organizationId: string;
}

@Injectable()
export class FeedbackAiService {
  private readonly logger = new Logger(FeedbackAiService.name);

  constructor(
    private readonly aiService: VercelAiService,
    private readonly embeddingService: EmbeddingService,
  ) {}

  isAvailable(): boolean {
    return this.aiService.isAvailable();
  }

  async extractInsights(dto: ExtractInsightsDto): Promise<ExtractedInsights> {
    if (!this.aiService.getGateway()) {
      this.logger.warn('AI service not available, returning empty insights');
      return this.emptyInsights();
    }

    const systemPrompt = this.buildExtractionSystemPrompt(dto.sourceType);
    const userPrompt = this.buildExtractionUserPrompt(dto.text);

    try {
      const { output } = await generateText({
        model: await this.aiService.getLanguageModel(FEEDBACK_EXTRACTION_MODEL, {
          traceId: `feedback_extract_${dto.organizationId}_${Date.now()}`,
          groups: { organization: dto.organizationId },
          privacyMode: true,
          properties: {
            aiSurface: 'gateway-feedback-insights',
            sourceType: dto.sourceType,
          },
        }),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        allowSystemInMessages: true,
        // Shallow `unknown` instantiation avoids the `DeepPartial` recursion
        // limit; the result is validated/cast back to the concrete type below.
        output: Output.object<unknown>({
          schema: ExtractedInsightsSchema as unknown as FlexibleSchema<unknown>,
        }),
        temperature: 0.3,
        providerOptions: mergeBedrockGatewayProviderOptions(),
      });

      if (!output) {
        this.logger.warn('AI did not return structured output');
        return this.emptyInsights();
      }

      // Normalize insights to ensure context is always present
      return this.normalizeInsights(output as unknown as ExtractedInsights);
    } catch (error) {
      this.logger.error('Failed to extract insights from feedback', error);
      return this.emptyInsights();
    }
  }

  async generateEmbedding(text: string): Promise<number[]> {
    if (!this.embeddingService.isAvailable()) {
      throw new Error('Embedding service not configured');
    }
    return this.embeddingService.embed(text);
  }

  private buildExtractionSystemPrompt(sourceType: string): string {
    return `You are a product insights extraction assistant. Your job is to analyze user feedback, interviews, surveys, or support conversations and extract structured insights.

## Your Task
Extract the following from the provided text:
1. **Pain Points**: Problems, frustrations, blockers users are experiencing
2. **Feature Requests**: Desired features, improvements, or new capabilities
3. **User Quotes**: Memorable quotes that capture sentiment or key points
4. **Themes**: Recurring topics or patterns across the feedback
5. **Sentiment**: Overall emotional tone and sentiment score

## Source Context
This feedback is from: ${sourceType}
- Interviews: Focus on user needs, workflows, pain points
- Surveys: Look for patterns and common responses
- Support tickets: Extract problems and feature requests
- Feature request platforms: Focus on demand signals and use cases

## Output Format
Return a JSON object with this exact structure:
{
  "painPoints": [
    {
      "text": "Clear description of the pain point",
      "severity": "low" | "medium" | "high",
      "confidence": 0.0-1.0,
      "context": "Quote or context where this was mentioned"
    }
  ],
  "featureRequests": [
    {
      "text": "Description of requested feature",
      "priority": "low" | "medium" | "high",
      "confidence": 0.0-1.0,
      "context": "Quote or context",
      "userImpact": "Who would benefit and how"
    }
  ],
  "userQuotes": [
    {
      "text": "Exact quote",
      "sentiment": "positive" | "neutral" | "negative",
      "context": "What they were discussing",
      "category": "onboarding" | "billing" | "features" | etc.
    }
  ],
  "themes": [
    {
      "name": "Theme name",
      "confidence": 0.0-1.0,
      "relatedTopics": ["related", "topics"]
    }
  ],
  "sentiment": {
    "overall": "positive" | "neutral" | "negative",
    "score": -1.0 to 1.0
  }
}

## Guidelines
- Be precise: Extract actual statements, not interpretations
- Severity: High = blocks users, Medium = significant friction, Low = minor annoyance
- Priority: High = many users want this, Medium = some users, Low = niche request
- Confidence: Based on clarity and explicitness of the statement
- Themes: Group related pain points/requests together
- Sentiment score: -1 (very negative) to 1 (very positive), 0 = neutral

## Quality Checks
- Only extract clear, explicit statements
- Don't infer pain points that aren't stated
- Don't create feature requests from vague suggestions
- Validate that quotes are actual quotes, not summaries`;
  }

  private buildExtractionUserPrompt(text: string): string {
    return `Analyze the following feedback and extract insights:

${text}

Return the structured JSON with all extracted insights.`;
  }

  private normalizeInsights(insights: ExtractedInsights): ExtractedInsights {
    return {
      painPoints: insights.painPoints.map((pp) => ({
        ...pp,
        // Ensure context is present - fallback to text if missing
        context: pp.context?.trim() || pp.text,
      })),
      featureRequests: insights.featureRequests.map((fr) => ({
        ...fr,
        // Ensure context is present - fallback to text if missing
        context: fr.context?.trim() || fr.text,
      })),
      userQuotes: insights.userQuotes.map((uq) => ({
        ...uq,
        // Ensure context is present - fallback to text if missing
        context: uq.context?.trim() || uq.text,
      })),
      themes: insights.themes ?? [],
      sentiment: insights.sentiment ?? { overall: 'neutral', score: 0 },
    };
  }

  private emptyInsights(): ExtractedInsights {
    return {
      painPoints: [],
      featureRequests: [],
      userQuotes: [],
      themes: [],
      sentiment: { overall: 'neutral', score: 0 },
    };
  }
}
