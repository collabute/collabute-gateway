import type { AppSumoLicense } from '@/database/schema/appsumo';
import type { PaidPersonalTier } from '@/commerce/billing/billing.types';
import type {
  AppSumoEventRecord,
  AppSumoLicenseLookup,
  AppSumoLicensePatch,
  AppSumoLicenseStore,
} from './appsumo.store';

/** In-memory AppSumoLicenseStore for specs. Mirrors the unique license_key. */
export class FakeAppSumoStore implements AppSumoLicenseStore {
  readonly licenses = new Map<string, AppSumoLicense>();
  readonly events: AppSumoEventRecord[] = [];
  readonly lifetimeTiers = new Map<string, PaidPersonalTier | null>();
  readonly lockedUsers: string[] = [];

  transaction<T>(fn: (store: AppSumoLicenseStore) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async recordEvent(record: AppSumoEventRecord): Promise<void> {
    this.events.push(record);
  }

  async findLicense(licenseKey: string): Promise<AppSumoLicense | null> {
    return this.licenses.get(licenseKey) ?? null;
  }

  async saveLicense(licenseKey: string, patch: AppSumoLicensePatch): Promise<AppSumoLicense> {
    const now = new Date();
    const existing: AppSumoLicense = this.licenses.get(licenseKey) ?? {
      id: `lic_${this.licenses.size + 1}`,
      licenseKey,
      prevLicenseKey: null,
      parentLicenseKey: null,
      tier: null,
      status: 'inactive',
      userId: null,
      organizationId: null,
      activatedAt: null,
      deactivatedAt: null,
      linkedAt: null,
      claimTokenHash: null,
      claimExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    const row = { ...existing, ...defined, updatedAt: now } as AppSumoLicense;
    this.licenses.set(licenseKey, row);
    return row;
  }

  async findLicenseByClaim(claimTokenHash: string, now: Date): Promise<AppSumoLicense | null> {
    return (
      [...this.licenses.values()].find(
        (row) =>
          row.claimTokenHash === claimTokenHash &&
          row.claimExpiresAt !== null &&
          row.claimExpiresAt.getTime() > now.getTime(),
      ) ?? null
    );
  }

  async lockUser(userId: string): Promise<void> {
    this.lockedUsers.push(userId);
  }

  async activeTiers(userId: string): Promise<number[]> {
    return [...this.licenses.values()]
      .filter(
        (row) =>
          row.userId === userId &&
          row.status === 'active' &&
          row.parentLicenseKey === null &&
          row.tier !== null,
      )
      .map((row) => row.tier as number);
  }

  async setLifetimeTier(userId: string, tier: PaidPersonalTier | null): Promise<void> {
    this.lifetimeTiers.set(userId, tier);
  }

  async lookup(licenseKey: string): Promise<AppSumoLicenseLookup | null> {
    const license = this.licenses.get(licenseKey);
    if (!license) return null;
    return {
      license,
      user: license.userId
        ? { id: license.userId, email: `${license.userId}@example.com`, name: null }
        : null,
      lifetimeTier: license.userId ? (this.lifetimeTiers.get(license.userId) ?? null) : null,
      successors: [...this.licenses.values()].filter((row) => row.prevLicenseKey === licenseKey),
      events: [],
    };
  }
}
