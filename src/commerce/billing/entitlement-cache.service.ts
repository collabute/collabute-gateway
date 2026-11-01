import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { TtlCache } from '@/core/common/utils/ttl-cache';
import type { BillingEntitlement, UserEntitlement } from './billing.types';

/**
 * Per-org TTL cache for computed entitlements, with in-flight deduplication
 * so one slow org doesn't fan out N concurrent billing cascades.
 *
 * Kept dependency-free (no BillingService/EntitlementService imports) so both
 * services can inject it without a circular dependency: EntitlementService
 * reads through it, BillingService invalidates on billing-row writes.
 *
 * Staleness bounds: billing-row writes and usage increments invalidate
 * explicitly; team-size changes happen in proxied backend services (no
 * gateway hook), so those are only as stale as the TTL.
 */
@Injectable()
export class EntitlementCacheService {
  private readonly cache: TtlCache<string, BillingEntitlement>;
  private readonly inflight = new Map<string, Promise<BillingEntitlement>>();
  /** Personal plans (BILLING_V2): the same cache keyed by user id. */
  private readonly userCache: TtlCache<string, UserEntitlement>;
  private readonly userInflight = new Map<string, Promise<UserEntitlement>>();

  constructor(configService: ConfigService) {
    const ttlMs = configService.get('ENTITLEMENT_CACHE_TTL_MS');
    this.cache = new TtlCache({ ttlMs, maxEntries: 2000 });
    this.userCache = new TtlCache({ ttlMs, maxEntries: 5000 });
  }

  async getOrCompute(
    organizationId: string,
    compute: () => Promise<BillingEntitlement>,
  ): Promise<BillingEntitlement> {
    const cached = this.cache.get(organizationId);
    if (cached) return cached;

    const pending = this.inflight.get(organizationId);
    if (pending) return pending;

    const promise = compute()
      .then((entitlement) => {
        this.cache.set(organizationId, entitlement);
        return entitlement;
      })
      .finally(() => {
        this.inflight.delete(organizationId);
      });

    this.inflight.set(organizationId, promise);
    return promise;
  }

  invalidate(organizationId: string): void {
    this.cache.delete(organizationId);
  }

  async getOrComputeUser(
    userId: string,
    compute: () => Promise<UserEntitlement>,
  ): Promise<UserEntitlement> {
    const cached = this.userCache.get(userId);
    if (cached) return cached;

    const pending = this.userInflight.get(userId);
    if (pending) return pending;

    const promise = compute()
      .then((entitlement) => {
        // A write that landed while this computed has already invalidated;
        // only cache if nobody invalidated in the meantime.
        if (this.userInflight.get(userId) === promise) this.userCache.set(userId, entitlement);
        return entitlement;
      })
      .finally(() => {
        if (this.userInflight.get(userId) === promise) this.userInflight.delete(userId);
      });

    this.userInflight.set(userId, promise);
    return promise;
  }

  invalidateUser(userId: string): void {
    this.userCache.delete(userId);
    this.userInflight.delete(userId);
  }

  clear(): void {
    this.cache.clear();
    this.userCache.clear();
  }
}
