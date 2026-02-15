import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { createGateway, generateText, Output } from 'ai';
import type { ZodSchema } from 'zod';

export interface GenerateTextRequest {
  model: string;
  messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }>;
  temperature?: number;
  maxTokens?: number;
}

@Injectable()
export class VercelAiService {
  private readonly logger = new Logger(VercelAiService.name);
  private readonly gateway: ReturnType<typeof createGateway> | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');

    if (!apiKey) {
      this.logger.warn('AI_GATEWAY_API_KEY not configured - AI features disabled');
      this.gateway = null;
    } else {
      this.gateway = createGateway({ apiKey: apiKey as string });
    }
  }

  isAvailable(): boolean {
    return this.gateway !== null;
  }

  getGateway(): ReturnType<typeof createGateway> | null {
    return this.gateway;
  }

  /**
   * Generate text response
   */
  async generateText(request: GenerateTextRequest): Promise<string> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    const model = this.gateway.languageModel(request.model);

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
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    const model = this.gateway.languageModel(request.model);

    const { output } = await generateText({
      model,
      messages: request.messages,
      // @ts-expect-error - AI SDK has deep type instantiation that TypeScript struggles with
      output: Output.object({ schema: request.schema }),
      temperature: request.temperature,
    });

    if (output === undefined) {
      throw new Error('AI model did not return structured output');
    }

    return output;
  }
}
