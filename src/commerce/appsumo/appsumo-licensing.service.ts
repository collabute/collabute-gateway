import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { AppSumoLicense } from '@/database/schema/appsumo';
import {
  APPSUMO_CLAIM_TTL_MS,
  isAppSumoEvent,
  planForAppSumoTier,
  type AppSumoWebhookPayload,
} from './appsumo.types';
import { AppSumoStore, type AppSumoLicenseStore, type AppSumoLicenseLookup } from './appsumo.store';

export type AppSumoClaimResult =
  | { outcome: 'linked'; license: AppSumoLicense }
  | { outcome: 'invalid' }
  | { outcome: 'taken' };

export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * AppSumo Licensing API v2. Webhooks keep each license's status; OAuth links a
 * license to a Collabute user. A user's lifetime tier is always recomputed
 * from their active licenses, so events can arrive in any order.
 */
@Injectable()
export class AppSumoLicensingService {
  private readonly logger = new Logger(AppSumoLicensingService.name);

  constructor(
    @Inject(AppSumoStore) private readonly store: AppSumoLicenseStore,
    @Optional() private readonly entitlements?: EntitlementService,
  ) {}

  async handleWebhook(payload: AppSumoWebhookPayload): Promise<void> {
    const record = {
      licenseKey: payload.license_key,
      event: payload.event,
      test: payload.test === true,
      payload: payload as Record<string, unknown>,
    };

    if (record.test) {
      await this.store.recordEvent(record);
      return;
    }

    const affectedUsers = await this.store.transaction(async (store) => {
      await store.recordEvent(record);
      const users = await this.applyEvent(store, payload, new Date());
      for (const userId of users) await this.recomputeGrant(store, userId);
      return users;
    });

    for (const userId of affectedUsers) this.entitlements?.invalidateUser(userId);
  }

  private async applyEvent(
    store: AppSumoLicenseStore,
    payload: AppSumoWebhookPayload,
    now: Date,
  ): Promise<Set<string>> {
    const users = new Set<string>();
    const key = payload.license_key;
    const existing = await store.findLicense(key);
    if (existing?.userId) users.add(existing.userId);
    const tier = payload.tier ?? existing?.tier ?? null;
    const parentLicenseKey = payload.parent_license_key ?? existing?.parentLicenseKey ?? null;

    if (!isAppSumoEvent(payload.event)) {
      this.logger.warn(`Ignoring unknown AppSumo event "${payload.event}"`);
      return users;
    }

    switch (payload.event) {
      case 'purchase':
      case 'migrate':
        await store.saveLicense(key, { tier, parentLicenseKey });
        return users;

      case 'activate':
        if (existing?.status === 'deactivated') {
          this.logger.warn(
            `AppSumo activate for deactivated license ${key}; keeping it deactivated`,
          );
          return users;
        }
        await store.saveLicense(key, {
          tier,
          parentLicenseKey,
          status: 'active',
          activatedAt: existing?.activatedAt ?? now,
        });
        return users;

      case 'upgrade':
      case 'downgrade': {
        const prevKey = payload.prev_license_key ?? existing?.prevLicenseKey ?? null;
        const prev = prevKey ? await store.findLicense(prevKey) : null;
        if (prev?.userId) users.add(prev.userId);
        if (prev && prev.status !== 'deactivated') {
          await store.saveLicense(prev.licenseKey, { status: 'deactivated', deactivatedAt: now });
        }
        if (existing?.status === 'deactivated') return users;
        await store.saveLicense(key, {
          tier,
          parentLicenseKey,
          prevLicenseKey: prevKey,
          status: 'active',
          activatedAt: existing?.activatedAt ?? now,
          userId: existing?.userId ?? prev?.userId ?? undefined,
          organizationId: existing?.organizationId ?? prev?.organizationId ?? undefined,
          linkedAt: existing?.linkedAt ?? (prev?.userId ? now : undefined),
        });
        return users;
      }

      case 'deactivate':
        await store.saveLicense(key, {
          tier,
          parentLicenseKey,
          status: 'deactivated',
          deactivatedAt: existing?.deactivatedAt ?? now,
        });
        return users;
    }
  }

  private async recomputeGrant(store: AppSumoLicenseStore, userId: string): Promise<void> {
    await store.lockUser(userId);
    const tiers = await store.activeTiers(userId);
    const best = tiers.length ? Math.max(...tiers) : null;
    await store.setLifetimeTier(userId, planForAppSumoTier(best));
  }

  /** Starts linking `licenseKey` after OAuth; returns the one-time claim token for the browser. */
  async startClaim(licenseKey: string, now = new Date()): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.store.saveLicense(licenseKey, {
      claimTokenHash: hashClaimToken(token),
      claimExpiresAt: new Date(now.getTime() + APPSUMO_CLAIM_TTL_MS),
    });
    return token;
  }

  findClaim(token: string, now = new Date()): Promise<AppSumoLicense | null> {
    return this.store.findLicenseByClaim(hashClaimToken(token), now);
  }

  /** Links the claimed license to the signed-in user and applies their tier. */
  async completeClaim(
    token: string,
    account: { id: string; activeOrganizationId: string | null },
    now = new Date(),
  ): Promise<AppSumoClaimResult> {
    const result = await this.store.transaction<AppSumoClaimResult>(async (store) => {
      const license = await store.findLicenseByClaim(hashClaimToken(token), now);
      if (!license) return { outcome: 'invalid' };
      if (license.userId && license.userId !== account.id) return { outcome: 'taken' };

      const linked = await store.saveLicense(license.licenseKey, {
        userId: account.id,
        organizationId: license.organizationId ?? account.activeOrganizationId ?? undefined,
        linkedAt: license.linkedAt ?? now,
        claimTokenHash: null,
        claimExpiresAt: null,
      });
      await this.recomputeGrant(store, account.id);
      return { outcome: 'linked', license: linked };
    });

    if (result.outcome === 'linked') this.entitlements?.invalidateUser(account.id);
    else this.logger.warn(`AppSumo claim ${result.outcome} for user ${account.id}`);
    return result;
  }

  async lookup(licenseKey: string): Promise<AppSumoLicenseLookup | null> {
    const found = await this.store.lookup(licenseKey);
    return found && { ...found, license: { ...found.license, claimTokenHash: null } };
  }
}
