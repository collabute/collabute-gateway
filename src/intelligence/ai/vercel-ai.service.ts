import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { createGateway, generateText, Output } from 'ai';
import type { FlexibleSchema } from 'ai';
import { PostHog } from 'posthog-node';
import type { ZodSchema } from 'zod';
import {
  AI_GATEWAY_CHAT_MODEL,
  mergeBedrockGatewayProviderOptions,
} from './ai-gateway-provider';

type PosthogAiModule = typeof import('@posthog/ai');
type WithPosthogTracing = PosthogAiModule['withTracing'];

const importPosthogAi = new Function('specifier', 'return import(specifier)') as (
  specifier: '@posthog/ai',
) => Promise<PosthogAiModule>;

export interface GenerateTextRequest {
  model: string;
  messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }>;
  temperature?: number;
  maxTokens?: number;
  analytics?: LlmAnalyticsContext;
}

export interface LlmAnalyticsContext {
  distinctId?: string;
  traceId?: string;
  properties?: Record<string, unknown>;
  groups?: Record<string, string>;
  privacyMode?: boolean;
}

@Injectable()
export class VercelAiService implements OnModuleDestroy {
  private readonly logger = new Logger(VercelAiService.name);
  private readonly gateway: ReturnType<typeof createGateway> | null;
  private readonly posthogClient: PostHog | null;
  private posthogTracing: Promise<WithPosthogTracing | null> | null = null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    const posthogApiKey = this.configService.get('POSTHOG_PROJECT_API_KEY') as string | undefined;
    const posthogHost =
      (this.configService.get('POSTHOG_HOST') as string | undefined) ?? 'https://us.i.posthog.com';

    if (!apiKey) {
      this.logger.warn('AI_GATEWAY_API_KEY not configured - AI features disabled');
      this.gateway = null;
    } else {
      this.gateway = createGateway({ apiKey: apiKey as string });
    }

    this.posthogClient = posthogApiKey ? new PostHog(posthogApiKey, { host: posthogHost }) : null;
  }

  private async getPosthogTracing(): Promise<WithPosthogTracing | null> {
    if (!this.posthogClient) return null;
    if (!this.posthogTracing) {
      this.posthogTracing = importPosthogAi('@posthog/ai')
        .then((module) => module.withTracing)
        .catch((error) => {
          this.logger.warn(`PostHog AI tracing unavailable: ${String(error)}`);
          return null;
        });
    }
    return this.posthogTracing;
  }

  private async withPosthogTracing<TModel>(
    model: TModel,
    analytics?: LlmAnalyticsContext,
  ): Promise<TModel> {
    if (!this.posthogClient) return model;
    const withTracing = await this.getPosthogTracing();
    if (!withTracing) return model;
    this.identifyForTracing(analytics);
    return withTracing(model as Parameters<typeof withTracing>[0], this.posthogClient, {
      posthogDistinctId: analytics?.distinctId,
      posthogTraceId: analytics?.traceId,
      posthogProperties: analytics?.properties,
      posthogGroups: analytics?.groups,
      posthogPrivacyMode: analytics?.privacyMode ?? true,
    }) as unknown as TModel;
  }

  async getLanguageModel(
    modelId: string,
    analytics?: LlmAnalyticsContext,
  ): Promise<ReturnType<ReturnType<typeof createGateway>['languageModel']>> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }
    if (modelId !== AI_GATEWAY_CHAT_MODEL) {
      this.logger.warn(
        `Ignoring non-compliant model "${modelId}"; using ${AI_GATEWAY_CHAT_MODEL} via Bedrock`,
      );
    }
    return this.withPosthogTracing(this.gateway.languageModel(AI_GATEWAY_CHAT_MODEL), analytics);
  }

  isAvailable(): boolean {
    return this.gateway !== null;
  }

  getGateway(): ReturnType<typeof createGateway> | null {
    return this.gateway;
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.posthogClient) return;
    await this.posthogClient.shutdown();
  }

  private extractUserEmail(analytics?: LlmAnalyticsContext): string | undefined {
    const properties = analytics?.properties;
    const candidate =
      (typeof properties?.userEmail === 'string' && properties.userEmail) ||
      (typeof properties?.email === 'string' && properties.email) ||
      undefined;
    if (!candidate) return undefined;
    const email = candidate.trim().toLowerCase();
    if (!email || email === 'unknown@example.com') return undefined;
    return email;
  }

  private identifyForTracing(analytics?: LlmAnalyticsContext): void {
    if (!this.posthogClient || !analytics?.distinctId) return;
    const email = this.extractUserEmail(analytics);
    if (!email) return;
    this.posthogClient.identify({
      distinctId: analytics.distinctId,
      properties: {
        email,
        userEmail: email,
      },
    });
  }

  async generateText(request: GenerateTextRequest): Promise<string> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    const model = await this.getLanguageModel(request.model, request.analytics);

    const { text } = await generateText({
      model,
      messages: request.messages,
      // Callers embed their system prompt as the first message rather than passing `instructions`.
      allowSystemInMessages: true,
      temperature: request.temperature,
      providerOptions: mergeBedrockGatewayProviderOptions(),
    });

    return text;
  }

  async generateStructuredOutput<T>(
    request: GenerateTextRequest & { schema: ZodSchema<T> },
  ): Promise<T> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    const model = await this.getLanguageModel(request.model, request.analytics);

    const objectOutput = Output.object<unknown>({
      schema: request.schema as unknown as FlexibleSchema<unknown>,
    });

    const { output } = await generateText({
      model,
      messages: request.messages,
      allowSystemInMessages: true,
      output: objectOutput,
      temperature: request.temperature,
      providerOptions: mergeBedrockGatewayProviderOptions(),
    });

    if (output === undefined) {
      throw new Error('AI model did not return structured output');
    }

    const parsed = request.schema.safeParse(output);
    if (!parsed.success) {
      this.logger.warn(
        `Structured output failed schema validation: ${parsed.error.message}`,
      );
      throw new Error('AI model returned output that failed schema validation');
    }

    return parsed.data;
  }
}
