import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { DrizzleService, type Database } from '@/database/drizzle.service';
import {
  appsumoLicenseEvents,
  appsumoLicenses,
  type AppSumoLicense,
  type AppSumoLicenseEvent,
} from '@/database/schema/appsumo';
import { user } from '@/database/schema/auth';
import { userBilling } from '@/database/schema/billing';
import type { PaidPersonalTier } from '@/commerce/billing/billing.types';

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

export type AppSumoLicensePatch = Partial<
  Omit<typeof appsumoLicenses.$inferInsert, 'id' | 'licenseKey' | 'createdAt' | 'updatedAt'>
>;

export interface AppSumoEventRecord {
  licenseKey: string;
  event: string;
  test: boolean;
  payload: Record<string, unknown>;
}

export interface AppSumoLicenseLookup {
  license: AppSumoLicense;
  user: { id: string; email: string; name: string | null } | null;
  lifetimeTier: string | null;
  successors: AppSumoLicense[];
  events: AppSumoLicenseEvent[];
}

/** The SQL behind AppSumo licensing. Methods called inside `transaction` run on that transaction. */
export interface AppSumoLicenseStore {
  transaction<T>(fn: (store: AppSumoLicenseStore) => Promise<T>): Promise<T>;
  recordEvent(record: AppSumoEventRecord): Promise<void>;
  findLicense(licenseKey: string): Promise<AppSumoLicense | null>;
  saveLicense(licenseKey: string, patch: AppSumoLicensePatch): Promise<AppSumoLicense>;
  findLicenseByClaim(claimTokenHash: string, now: Date): Promise<AppSumoLicense | null>;
  /** Serializes grant recomputation for one user until the transaction ends. */
  lockUser(userId: string): Promise<void>;
  /** Tiers of the user's active deal licenses (add-ons excluded). */
  activeTiers(userId: string): Promise<number[]>;
  setLifetimeTier(userId: string, tier: PaidPersonalTier | null): Promise<void>;
  lookup(licenseKey: string): Promise<AppSumoLicenseLookup | null>;
}

function definedOnly<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

class DrizzleAppSumoStore implements AppSumoLicenseStore {
  constructor(private readonly executor: () => Executor) {}

  private get db(): Executor {
    return this.executor();
  }

  transaction<T>(fn: (store: AppSumoLicenseStore) => Promise<T>): Promise<T> {
    return this.db.transaction((tx) => fn(new DrizzleAppSumoStore(() => tx)));
  }

  async recordEvent(record: AppSumoEventRecord): Promise<void> {
    await this.db.insert(appsumoLicenseEvents).values(record);
  }

  async findLicense(licenseKey: string): Promise<AppSumoLicense | null> {
    const [row] = await this.db
      .select()
      .from(appsumoLicenses)
      .where(eq(appsumoLicenses.licenseKey, licenseKey))
      .limit(1);
    return row ?? null;
  }

  async saveLicense(licenseKey: string, patch: AppSumoLicensePatch): Promise<AppSumoLicense> {
    const values = definedOnly(patch);
    const [row] = await this.db
      .insert(appsumoLicenses)
      .values({ licenseKey, ...values })
      .onConflictDoUpdate({
        target: appsumoLicenses.licenseKey,
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    return row;
  }

  async findLicenseByClaim(claimTokenHash: string, now: Date): Promise<AppSumoLicense | null> {
    const [row] = await this.db
      .select()
      .from(appsumoLicenses)
      .where(
        and(
          eq(appsumoLicenses.claimTokenHash, claimTokenHash),
          gt(appsumoLicenses.claimExpiresAt, now),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async lockUser(userId: string): Promise<void> {
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`appsumo:${userId}`}))`);
  }

  async activeTiers(userId: string): Promise<number[]> {
    const rows = await this.db
      .select({ tier: appsumoLicenses.tier })
      .from(appsumoLicenses)
      .where(
        and(
          eq(appsumoLicenses.userId, userId),
          eq(appsumoLicenses.status, 'active'),
          isNull(appsumoLicenses.parentLicenseKey),
        ),
      );
    return rows.flatMap((row) => (row.tier == null ? [] : [row.tier]));
  }

  async setLifetimeTier(userId: string, tier: PaidPersonalTier | null): Promise<void> {
    await this.db
      .insert(userBilling)
      .values({ userId, lifetimeTier: tier })
      .onConflictDoUpdate({
        target: userBilling.userId,
        set: { lifetimeTier: tier, updatedAt: new Date() },
      });
  }

  async lookup(licenseKey: string): Promise<AppSumoLicenseLookup | null> {
    const license = await this.findLicense(licenseKey);
    if (!license) return null;

    const [owner, billing, successors, events] = await Promise.all([
      license.userId
        ? this.db
            .select({ id: user.id, email: user.email, name: user.name })
            .from(user)
            .where(eq(user.id, license.userId))
            .limit(1)
        : Promise.resolve([]),
      license.userId
        ? this.db
            .select({ lifetimeTier: userBilling.lifetimeTier })
            .from(userBilling)
            .where(eq(userBilling.userId, license.userId))
            .limit(1)
        : Promise.resolve([]),
      this.db.select().from(appsumoLicenses).where(eq(appsumoLicenses.prevLicenseKey, licenseKey)),
      this.db
        .select()
        .from(appsumoLicenseEvents)
        .where(eq(appsumoLicenseEvents.licenseKey, licenseKey))
        .orderBy(desc(appsumoLicenseEvents.receivedAt))
        .limit(50),
    ]);

    return {
      license,
      user: owner[0] ?? null,
      lifetimeTier: billing[0]?.lifetimeTier ?? null,
      successors,
      events,
    };
  }
}

/** Nest provider for the Drizzle-backed store. */
@Injectable()
export class AppSumoStore extends DrizzleAppSumoStore {
  constructor(drizzle: DrizzleService) {
    super(() => drizzle.db);
  }
}
