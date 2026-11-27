import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import Redis from 'ioredis';

export type RedisMessageHandler = (channel: string, message: string) => void;

export interface FixedWindowRateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;
  private subscriber: Redis | null = null;
  private readonly subscriptions = new Map<string, RedisMessageHandler[]>();

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get('REDIS_URL');

    if (!redisUrl) {
      this.logger.warn('REDIS_URL not configured - Redis features disabled');
      this.client = null;
      return;
    }

    this.client = new Redis(redisUrl, {
      lazyConnect: false,
      maxRetriesPerRequest: 3,
    });

    this.client.on('connect', () => {
      this.logger.log('Redis connected');
    });

    this.client.on('error', (error: Error) => {
      this.logger.error('Redis connection error', error);
    });
  }

  isAvailable(): boolean {
    return this.client !== null;
  }

  onModuleDestroy(): void {
    if (this.subscriber) {
      void this.subscriber.quit();
    }
    if (this.client) {
      void this.client.quit();
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.client) throw new Error('Redis is not configured');

    if (ttlSeconds) {
      await this.client.setex(key, ttlSeconds, value);
    } else {
      await this.client.set(key, value);
    }
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (!this.client) throw new Error('Redis is not configured');
    const result = await this.client.set(key, value, 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async get(key: string): Promise<string | null> {
    if (!this.client) throw new Error('Redis is not configured');
    return this.client.get(key);
  }

  async getDel(key: string): Promise<string | null> {
    if (!this.client) throw new Error('Redis is not configured');
    return this.client.getdel(key);
  }

  async del(key: string): Promise<void> {
    if (!this.client) throw new Error('Redis is not configured');
    await this.client.del(key);
  }

  /** Adds `cost` (default 1) to the window's count, e.g. one per email recipient. */
  async consumeFixedWindow(
    key: string,
    limit: number,
    windowSeconds: number,
    cost = 1,
  ): Promise<FixedWindowRateLimitResult> {
    if (!this.client) throw new Error('Redis is not configured');

    const result = (await this.client.eval(
      `
        local current = redis.call('INCRBY', KEYS[1], ARGV[2])
        if current == tonumber(ARGV[2]) then
          redis.call('EXPIRE', KEYS[1], ARGV[1])
        end
        local ttl = redis.call('TTL', KEYS[1])
        return { current, ttl }
      `,
      1,
      key,
      windowSeconds,
      cost,
    )) as [number, number];

    const count = Number(result[0]);
    const retryAfterSeconds = Math.max(1, Number(result[1]));
    return { allowed: count <= limit, count, retryAfterSeconds };
  }

  /** Adds one credit to a counter (capped at `max`) and resets its TTL. Returns the new count. */
  async addCredit(key: string, ttlSeconds: number, max: number): Promise<number> {
    if (!this.client) throw new Error('Redis is not configured');
    const result = await this.client.eval(
      `
        local current = tonumber(redis.call('GET', KEYS[1]) or '0')
        if current < tonumber(ARGV[2]) then
          current = redis.call('INCR', KEYS[1])
        end
        redis.call('EXPIRE', KEYS[1], ARGV[1])
        return current
      `,
      1,
      key,
      ttlSeconds,
      max,
    );
    return Number(result);
  }

  /** Spends one credit if there is one. Returns false when the counter is empty or missing. */
  async takeCredit(key: string): Promise<boolean> {
    if (!this.client) throw new Error('Redis is not configured');
    const result = await this.client.eval(
      `
        local current = tonumber(redis.call('GET', KEYS[1]) or '0')
        if current > 0 then
          redis.call('DECR', KEYS[1])
          return 1
        end
        return 0
      `,
      1,
      key,
    );
    return Number(result) === 1;
  }

  async setJSON<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    await this.set(key, JSON.stringify(value), ttlSeconds);
  }

  async getJSON<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async publish(channel: string, message: string): Promise<void> {
    if (!this.client) throw new Error('Redis is not configured');
    await this.client.publish(channel, message);
  }

  async subscribe(channel: string, handler: RedisMessageHandler): Promise<void> {
    if (!this.client) throw new Error('Redis is not configured');

    // Create subscriber connection if not exists (pub/sub requires separate connection)
    if (!this.subscriber) {
      const redisUrl = this.configService.get('REDIS_URL');
      this.subscriber = new Redis(redisUrl!, {
        lazyConnect: false,
        maxRetriesPerRequest: 3,
      });

      this.subscriber.on('message', (ch: string, msg: string) => {
        const handlers = this.subscriptions.get(ch) || [];
        for (const h of handlers) {
          try {
            h(ch, msg);
          } catch (error) {
            this.logger.error(`Error in message handler for ${ch}`, error);
          }
        }
      });
    }

    // Track handlers
    const existing = this.subscriptions.get(channel) || [];
    existing.push(handler);
    this.subscriptions.set(channel, existing);

    // Subscribe if this is the first handler for this channel
    if (existing.length === 1) {
      await this.subscriber.subscribe(channel);
      this.logger.log(`Subscribed to Redis channel: ${channel}`);
    }
  }

  async unsubscribe(channel: string): Promise<void> {
    if (this.subscriber) {
      await this.subscriber.unsubscribe(channel);
      this.subscriptions.delete(channel);
      this.logger.log(`Unsubscribed from Redis channel: ${channel}`);
    }
  }
}
