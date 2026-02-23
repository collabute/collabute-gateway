import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { createId } from '@paralleldrive/cuid2';
import { PostHog } from 'posthog-node';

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
  private readonly client: PostHog | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('POSTHOG_PROJECT_API_KEY') as
      | string
      | undefined;
    const host =
      (this.configService.get('POSTHOG_HOST') as string | undefined) ??
      'https://us.i.posthog.com';

    if (!apiKey) {
      this.client = null;
      this.logger.warn(
        'POSTHOG_PROJECT_API_KEY not configured - custom analytics disabled',
      );
      return;
    }

    this.client = new PostHog(apiKey, { host });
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

  capture(input: CaptureInput): void {
    if (!this.client) return;
    this.client.capture({
      event: input.event,
      distinctId: input.distinctId || 'system',
      groups: input.groups,
      properties: {
        traceId: input.traceId,
        ...input.properties,
      },
    });
  }

  async flush(): Promise<void> {
    if (!this.client) return;
    await this.client.flush();
  }
}
