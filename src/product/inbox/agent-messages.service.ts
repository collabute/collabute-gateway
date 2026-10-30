import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { RedisService } from '@/core/redis/redis.service';
import { InboxService } from './inbox.service';
import type { InboxNotificationResponse } from './inbox.types';
import type { AgentMessageMetadata, NotifyUserArgs } from './agent-message';

export const AGENT_MESSAGE_RATE_LIMIT = 30;
export const AGENT_MESSAGE_RATE_WINDOW_SECONDS = 60 * 60;
const LIVE_PUSH_TIMEOUT_MS = 5_000;
/** Upper bound on the in-memory fallback; past it, the oldest windows are dropped. */
const LOCAL_BUCKETS_MAX = 10_000;

function hashIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface SendAgentMessageInput extends NotifyUserArgs {
  userId: string;
  organizationId: string;
  /** Resolved by the caller from the authenticated token, never from tool input. */
  agent: AgentMessageMetadata['agent'];
}

export type SendAgentMessageResult =
  | { status: 'delivered'; notification: InboxNotificationResponse }
  | { status: 'queued' }
  | { status: 'skipped'; reason: 'delivery_mode_off' | 'referenced_user_or_org_not_found' }
  | { status: 'rate_limited'; limit: number; retryAfterSeconds: number };

/**
 * Agent → user messages created by the gateway itself (the `notify.user` MCP
 * tool). Meeting-service's Flow writes AGENT_MESSAGE items through
 * `POST api/inbox/internal/create` instead and emits its own socket event, so
 * the live push lives here and not in InboxService.create.
 */
@Injectable()
export class AgentMessagesService {
  private readonly logger = new Logger(AgentMessagesService.name);
  /** Per-instance fallback for when Redis is not configured or unreachable. */
  private readonly localBuckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly inbox: InboxService,
    private readonly config: ConfigService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  async send(input: SendAgentMessageInput): Promise<SendAgentMessageResult> {
    const limit = await this.consumeRateLimit(input.userId);
    if (!limit.allowed) {
      return {
        status: 'rate_limited',
        limit: AGENT_MESSAGE_RATE_LIMIT,
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }

    const metadata: AgentMessageMetadata = { agent: input.agent, priority: input.priority };
    const result = await this.inbox.create({
      userId: input.userId,
      organizationId: input.organizationId,
      type: 'AGENT_MESSAGE',
      category: 'AGENT_MESSAGES',
      title: input.title,
      description: input.body,
      sourceType: 'AGENT',
      sourceId: input.agent.id,
      actionUrl: input.actionUrl,
      metadata,
    });

    if ('skipped' in result) return { status: 'skipped', reason: result.reason };
    if ('queued' in result) return { status: 'queued' };

    // Fire-and-forget: a failed live push must never fail the inbox write.
    this.emitLive(input.userId, result.notification).catch((error) => {
      this.logger.warn(
        `Live inbox push failed for notification ${result.notification.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });

    return { status: 'delivered', notification: result.notification };
  }

  private async consumeRateLimit(
    userId: string,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const key = `agent-message:user:${hashIdentifier(userId)}`;
    if (this.redis?.isAvailable()) {
      try {
        return await this.redis.consumeFixedWindow(
          key,
          AGENT_MESSAGE_RATE_LIMIT,
          AGENT_MESSAGE_RATE_WINDOW_SECONDS,
        );
      } catch (error) {
        // Degraded mode: fail open onto a per-instance limit rather than block messages.
        this.logger.warn(
          `Redis rate limit failed, using local limit: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const now = Date.now();
    this.pruneLocalBuckets(now);
    const bucket = this.localBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.localBuckets.delete(key);
      this.localBuckets.set(key, {
        count: 1,
        resetAt: now + AGENT_MESSAGE_RATE_WINDOW_SECONDS * 1000,
      });
      return { allowed: true, retryAfterSeconds: AGENT_MESSAGE_RATE_WINDOW_SECONDS };
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= AGENT_MESSAGE_RATE_LIMIT,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }

  /**
   * Drops expired windows, then the oldest ones while over the cap. Every
   * window has the same length, so Map insertion order is expiry order.
   */
  private pruneLocalBuckets(now: number): void {
    for (const [key, bucket] of this.localBuckets) {
      if (bucket.resetAt > now && this.localBuckets.size < LOCAL_BUCKETS_MAX) break;
      this.localBuckets.delete(key);
    }
  }

  /** Meeting-service owns the desktop socket; ask it to emit the new item. */
  private async emitLive(userId: string, notification: InboxNotificationResponse): Promise<void> {
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!internalKey) return;

    const baseUrl = (this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001').replace(
      /\/+$/,
      '',
    );
    const response = await fetch(`${baseUrl}/internal/emit-inbox-notification`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-key': internalKey },
      body: JSON.stringify({ userId, notification }),
      signal: AbortSignal.timeout(LIVE_PUSH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`meeting-service responded ${response.status}`);
    }
  }
}
