import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 120;

type Bucket = {
  count: number;
  resetAt: number;
};

@Injectable()
export class McpRateLimitService {
  private readonly buckets = new Map<string, Bucket>();

  assertWithinLimit(
    key: string,
    maxRequests: number = MAX_REQUESTS_PER_WINDOW,
    windowMs: number = WINDOW_MS,
  ): void {
    const now = Date.now();
    const current = this.buckets.get(key);

    if (!current || current.resetAt <= now) {
      this.buckets.set(key, {
        count: 1,
        resetAt: now + windowMs,
      });
      return;
    }

    if (current.count >= maxRequests) {
      const retryAfterMs = Math.max(0, current.resetAt - now);
      throw new HttpException(
        `MCP rate limit exceeded. Retry after ${Math.ceil(retryAfterMs / 1000)}s.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    current.count += 1;
  }
}
