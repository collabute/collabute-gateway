import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { createGateway, generateText, generateObject } from 'ai';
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
   * Generate JSON response and parse it
   */
  async generateJson<T>(request: GenerateTextRequest, parser?: (text: string) => T): Promise<T> {
    const text = await this.generateText(request);

    // Clean up the response - remove markdown code blocks if present
    let cleanedText = text.trim();
    if (cleanedText.startsWith('```json')) {
      cleanedText = cleanedText.slice(7);
    } else if (cleanedText.startsWith('```')) {
      cleanedText = cleanedText.slice(3);
    }
    if (cleanedText.endsWith('```')) {
      cleanedText = cleanedText.slice(0, -3);
    }
    cleanedText = cleanedText.trim();

    if (parser) {
      return parser(cleanedText);
    }

    return JSON.parse(cleanedText) as T;
  }

  /**
   * Generate structured object response using Zod schema
   */
  async generateStructuredObject<T>(
    request: GenerateTextRequest & { schema: ZodSchema<T> },
  ): Promise<T> {
    if (!this.gateway) {
      throw new Error('AI Gateway not configured');
    }

    const model = this.gateway.languageModel(request.model);

    // @ts-expect-error - AI SDK has deep type instantiation that TypeScript struggles with
    // This is a known limitation and the code works correctly at runtime
    const { object } = await generateObject({
      model,
      messages: request.messages,
      schema: request.schema,
      temperature: request.temperature,
    });

    return object as T;
  }
}
