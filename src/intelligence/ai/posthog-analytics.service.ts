import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { createId } from '@paralleldrive/cuid2';
import {
  PostHogMCP,
  type InitializeCaptureData,
  type PreparedToolCall,
  type ToolCallCaptureData,
  type ToolsListCaptureData,
} from '@posthog/mcp';

type CaptureInput = {
  event: string;
  distinctId?: string;
  traceId?: string;
  groups?: Record<string, string>;
  properties?: Record<string, unknown>;
};

@Injectable()
export class PosthogAnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(PosthogAnalyticsService.name);
  private readonly client: PostHogMCP | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('POSTHOG_PROJECT_API_KEY') as string | undefined;
    const host =
      (this.configService.get('POSTHOG_HOST') as string | undefined) ?? 'https://us.i.posthog.com';

    if (!apiKey) {
      this.client = null;
      this.logger.warn('POSTHOG_PROJECT_API_KEY not configured - custom analytics disabled');
      return;
    }

    this.client = new PostHogMCP(apiKey, {
      host,
      enableExceptionAutocapture: true,
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    await this.client.shutdown();
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  newTraceId(prefix = 'trace'): string {
    return `${prefix}_${createId()}`;
  }

  private extractUserEmail(properties?: Record<string, unknown>): string | undefined {
    const candidate =
      (typeof properties?.userEmail === 'string' && properties.userEmail) ||
      (typeof properties?.email === 'string' && properties.email) ||
      undefined;
    if (!candidate) return undefined;
    const email = candidate.trim().toLowerCase();
    if (!email || email === 'unknown@example.com') return undefined;
    return email;
  }

  private identifyDistinctId(
    distinctId: string | undefined,
    properties?: Record<string, unknown>,
  ): void {
    if (!this.client || !distinctId) return;
    const email = this.extractUserEmail(properties);
    if (!email) return;
    this.client.identify({
      distinctId,
      properties: {
        email,
        userEmail: email,
      },
    });
  }

  capture(input: CaptureInput): void {
    if (!this.client) return;
    const distinctId = input.distinctId || 'system';
    const mergedProperties = {
      traceId: input.traceId,
      ...input.properties,
    };
    this.identifyDistinctId(distinctId, mergedProperties);
    const email = this.extractUserEmail(mergedProperties);

    this.client.capture({
      event: input.event,
      distinctId,
      groups: input.groups,
      properties: email
        ? {
            ...mergedProperties,
            $set: {
              email,
              userEmail: email,
            },
          }
        : mergedProperties,
    });
  }

  captureMcpInitialize(input: InitializeCaptureData): void {
    this.client?.captureInitialize(input);
  }

  captureMcpToolsList(input: ToolsListCaptureData): void {
    this.client?.captureToolsList(input);
  }

  captureMcpToolCall(input: ToolCallCaptureData): void {
    this.client?.captureToolCall(input);
  }

  prepareMcpTools<T extends { name: string; inputSchema: Record<string, unknown> }>(
    tools: T[],
  ): T[] {
    if (!this.client) return tools;
    return this.client.prepareToolList(tools as never) as T[];
  }

  prepareMcpToolCall(name: string, args: Record<string, unknown> | undefined): PreparedToolCall {
    if (!this.client) {
      return { args, isMissingCapability: false };
    }
    return this.client.prepareToolCall(name, args);
  }

  async flush(): Promise<void> {
    if (!this.client) return;
    await this.client.flush();
  }
}
