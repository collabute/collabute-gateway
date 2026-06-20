import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from '@/core/redis/redis.service';

// Note: 'google-calendar' removed - now handled by WorkOS Pipes
export type IntegrationProvider = 'slack' | 'linear' | 'zoom' | 'outlook' | 'notion';

interface IntegrationCodeData {
  userId: string;
  provider: IntegrationProvider;
  createdAt: number;
}

const CODE_TTL_SECONDS = 60; // 1 minute

@Injectable()
export class IntegrationCodeService {
  private readonly logger = new Logger(IntegrationCodeService.name);

  constructor(private readonly redis: RedisService) {}

  /**
   * Generates a secure one-time code for OAuth flow
   * The code is stored in Redis with a 60-second TTL
   */
  async generateCode(userId: string, provider: IntegrationProvider): Promise<string> {
    const code = randomBytes(32).toString('hex');
    const key = this.getRedisKey(code);

    const data: IntegrationCodeData = {
      userId,
      provider,
      createdAt: Date.now(),
    };

    await this.redis.setJSON(key, data, CODE_TTL_SECONDS);

    this.logger.debug(`Generated integration code for user ${userId}, provider ${provider}`);
    return code;
  }

  /**
   * Validates and consumes a one-time code
   * Returns the userId if valid, null if invalid or expired
   */
  async validateAndConsumeCode(
    code: string,
    expectedProvider: IntegrationProvider,
  ): Promise<string | null> {
    const key = this.getRedisKey(code);
    const data = await this.redis.getJSON<IntegrationCodeData>(key);

    if (!data) {
      this.logger.warn(`Invalid or expired integration code`);
      return null;
    }

    if (data.provider !== expectedProvider) {
      this.logger.warn(`Provider mismatch: expected ${expectedProvider}, got ${data.provider}`);
      return null;
    }

    // Delete the code (one-time use)
    await this.redis.del(key);

    this.logger.debug(`Validated integration code for user ${data.userId}`);
    return data.userId;
  }

  private getRedisKey(code: string): string {
    return `integration:code:${code}`;
  }
}
