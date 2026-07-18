import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { RedisService } from '@/core/redis/redis.service';

export const OAUTH_TRANSACTION_COOKIE = 'collabute-oauth';
export const OAUTH_TRANSACTION_HOST_COOKIE = '__Host-collabute-oauth';
export const OAUTH_TRANSACTION_TTL_SECONDS = 300;

export interface OAuthTransactionState {
  oauth_nonce_sha256: string;
  state_iat: number;
  state_exp: number;
}

interface StoredOAuthTransaction {
  client: string;
  issuedAt: number;
}

@Injectable()
export class OAuthTransactionService {
  constructor(private readonly redis: RedisService) {}

  async issue(client: string): Promise<OAuthTransactionState & { browserNonce: string }> {
    const now = Date.now();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const browserNonce = randomBytes(32).toString('base64url');
      const oauthNonceSha256 = this.hashNonce(browserNonce);
      const created = await this.redis.setIfAbsent(
        this.key(oauthNonceSha256),
        JSON.stringify({ client, issuedAt: now } satisfies StoredOAuthTransaction),
        OAUTH_TRANSACTION_TTL_SECONDS,
      );
      if (created) {
        return {
          browserNonce,
          oauth_nonce_sha256: oauthNonceSha256,
          state_iat: now,
          state_exp: now + OAUTH_TRANSACTION_TTL_SECONDS * 1000,
        };
      }
    }
    throw new Error('Could not reserve a unique OAuth transaction');
  }

  async consume(input: {
    client: string;
    nonceSha256: string;
    issuedAt: number;
    expiresAt: number;
    browserNonce?: string;
    requireBrowserBinding: boolean;
  }): Promise<boolean> {
    const now = Date.now();
    if (
      !/^[0-9a-f]{64}$/.test(input.nonceSha256) ||
      !Number.isSafeInteger(input.issuedAt) ||
      !Number.isSafeInteger(input.expiresAt) ||
      input.issuedAt > now ||
      input.expiresAt <= now ||
      input.expiresAt - input.issuedAt > OAUTH_TRANSACTION_TTL_SECONDS * 1000
    ) {
      return false;
    }
    if (input.requireBrowserBinding) {
      if (!input.browserNonce) return false;
      const actual = Buffer.from(this.hashNonce(input.browserNonce));
      const expected = Buffer.from(input.nonceSha256);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    }

    const raw = await this.redis.getDel(this.key(input.nonceSha256));
    if (!raw) return false;
    try {
      const stored = JSON.parse(raw) as StoredOAuthTransaction;
      return stored.client === input.client && stored.issuedAt === input.issuedAt;
    } catch {
      return false;
    }
  }

  private hashNonce(nonce: string): string {
    return createHash('sha256').update(nonce).digest('hex');
  }

  private key(nonceSha256: string): string {
    return `auth:oauth-transaction:${nonceSha256}`;
  }
}
