import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { generateText, Output } from 'ai';
import type { FlexibleSchema } from 'ai';
import { PostHog } from 'posthog-node';
import type { ZodSchema } from 'zod';
import {
  createOpenRouterProvider,
  OPENROUTER_CHAT_MODEL,
} from './openrouter-provider';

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
export class OpenRouterService implements OnModuleDestroy {
  private readonly logger = new Logger(OpenRouterService.name);
  private readonly provider: ReturnType<typeof createOpenRouterProvider> | null;
  private readonly posthogClient: PostHog | null;
  private posthogTracing: Promise<WithPosthogTracing | null> | null = null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('OPENROUTER_API_KEY');
    const posthogApiKey = this.configService.get('POSTHOG_PROJECT_API_KEY') as string | undefined;
    const posthogHost =
      (this.configService.get('POSTHOG_HOST') as string | undefined) ?? 'https://us.i.posthog.com';

    if (!apiKey) {
      this.logger.warn('OPENROUTER_API_KEY not configured - AI features disabled');
      this.provider = null;
    } else {
      this.provider = createOpenRouterProvider(apiKey);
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
  ): Promise<ReturnType<ReturnType<typeof createOpenRouterProvider>['chat']>> {
    if (!this.provider) {
      throw new Error('OpenRouter not configured');
    }
    if (modelId !== OPENROUTER_CHAT_MODEL) {
      this.logger.warn(
        `Ignoring non-compliant model "${modelId}"; using ${OPENROUTER_CHAT_MODEL}`,
      );
    }
    return this.withPosthogTracing(this.provider.chat(OPENROUTER_CHAT_MODEL), analytics);
  }

  isAvailable(): boolean {
    return this.provider !== null;
  }

  getProvider(): ReturnType<typeof createOpenRouterProvider> | null {
    return this.provider;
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

  /**
   * Generate text response
   */
  async generateText(request: GenerateTextRequest): Promise<string> {
    if (!this.provider) {
      throw new Error('OpenRouter not configured');
    }

    const model = await this.getLanguageModel(request.model, request.analytics);

    const { text } = await generateText({
      model,
      messages: request.messages,
      temperature: request.temperature,
    });

    return text;
  }

  /**
   * Generate structured output using Zod schema (modern AI SDK pattern)
   * Uses generateText with Output.object() instead of deprecated generateObject
   */
  async generateStructuredOutput<T>(
    request: GenerateTextRequest & { schema: ZodSchema<T> },
  ): Promise<T> {
    if (!this.provider) {
      throw new Error('OpenRouter not configured');
    }

    const model = await this.getLanguageModel(request.model, request.analytics);

    // Pin the output spec to a shallow `unknown` instantiation. `Output.object`
    // returns `Output<OBJECT, DeepPartial<OBJECT>, never>`, and `DeepPartial`
    // over a deeply-nested schema `T` exceeds TypeScript's generic recursion
    // limit under whole-program type-checking. The runtime schema is unchanged;
    // we restore the precise `T` on the returned value.
    const objectOutput = Output.object<unknown>({
      schema: request.schema as unknown as FlexibleSchema<unknown>,
    });

    const { output } = await generateText({
      model,
      messages: request.messages,
      output: objectOutput,
      temperature: request.temperature,
    });

    if (output === undefined) {
      throw new Error('AI model did not return structured output');
    }

    // Re-validate against the precise schema. The output spec above is pinned to
    // `unknown` to stay within TypeScript's recursion limit, so this is the only
    // place the full schema enforces the runtime contract for `T`.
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
