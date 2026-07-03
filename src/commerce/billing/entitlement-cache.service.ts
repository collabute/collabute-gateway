import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { TtlCache } from '@/core/common/utils/ttl-cache';
import type { BillingEntitlement } from './billing.types';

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

  constructor(configService: ConfigService) {
    this.cache = new TtlCache({
      ttlMs: configService.get('ENTITLEMENT_CACHE_TTL_MS'),
      maxEntries: 2000,
    });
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

  clear(): void {
    this.cache.clear();
  }
}
