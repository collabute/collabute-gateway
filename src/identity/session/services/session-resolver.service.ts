import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ConfigService } from '@/core/config/config.service';
import { TtlCache } from '@/core/common/utils/ttl-cache';
import {
  SESSION_VALIDATOR,
  SESSION_ENRICHER,
  type ISessionValidator,
  type ISessionEnricher,
} from '../interfaces/session-validator.interface';
import type { RequestUser } from '../types';
import { CaptureSessionProvenanceService } from './capture-session-provenance.service';

/**
 * Resolves a session token to an enriched RequestUser, caching the result so
 * the per-request validator/enricher work (user lookup, WorkOS org fetch,
 * membership + org queries) runs at most once per token per TTL window.
 *
 * Key is sha256(token): an entry can only be seeded by presenting that exact
 * token and only serves that token's own result, and token expiry naturally
 * rotates keys. Revoked-but-unexpired tokens are accepted for at most the
 * TTL — no worse than the existing local JWT verification. Failed
 * validations are not cached (invalid JWTs already fail locally and cheap).
 *
 * Login/auth flows should keep using SESSION_VALIDATOR directly; this cache
 * is for the request path (AuthGuard).
 */
@Injectable()
export class SessionResolverService {
  private readonly cache: TtlCache<string, RequestUser>;
  private readonly inflight = new Map<string, Promise<RequestUser | null>>();

  constructor(
    @Inject(SESSION_VALIDATOR)
    private readonly sessionValidator: ISessionValidator,
    @Inject(SESSION_ENRICHER)
    private readonly sessionEnricher: ISessionEnricher,
    configService: ConfigService,
    @Optional() private readonly captureProvenance?: CaptureSessionProvenanceService,
  ) {
    this.cache = new TtlCache({
      ttlMs: configService.get('SESSION_CACHE_TTL_MS'),
      maxEntries: 5000,
    });
  }

  async resolveUser(token: string): Promise<RequestUser | null> {
    const key = createHash('sha256').update(token).digest('hex');

    const cached = this.cache.get(key);
    if (cached) return cached;

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const promise = this.validateAndEnrich(key, token).finally(() => {
      this.inflight.delete(key);
    });

    this.inflight.set(key, promise);
    return promise;
  }

  /**
   * Trusted capture provenance is created immediately after a dashboard OAuth
   * callback. Remove a legacy result for that exact token so the next request
   * resolves the newly-persisted capture session instead of waiting for the
   * normal cache TTL.
   */
  invalidate(token: string): void {
    const key = createHash('sha256').update(token).digest('hex');
    this.cache.delete(key);
  }

  private async validateAndEnrich(key: string, token: string): Promise<RequestUser | null> {
    const sessionUser = await this.sessionValidator.validateSession(token);
    if (!sessionUser) return null;

    const enrichedUser = await this.sessionEnricher.enrichUser(sessionUser);
    if (!enrichedUser) return null;
    enrichedUser.verifiedSessionExpiresAt = sessionUser.verifiedSession?.expiresAt;

    if (this.captureProvenance) {
      enrichedUser.captureSession = await this.captureProvenance.resolveForUser(
        sessionUser.verifiedSession,
        enrichedUser,
      );
    }

    // A degraded fallback user (enricher DB blip: no membership, no org)
    // should not be pinned for the TTL — let the next request retry.
    // Trusted capture provenance must be re-resolved on every request so a
    // logout/revoke/expiry cannot remain BOT-capable for the general session
    // cache TTL. Legacy sessions retain the existing cache performance.
    if (
      (enrichedUser.membership !== null || enrichedUser.activeOrganizationId !== null) &&
      (enrichedUser.captureSession?.surface ?? 'LEGACY') === 'LEGACY'
    ) {
      this.cache.set(key, enrichedUser);
    }

    return enrichedUser;
  }
}
