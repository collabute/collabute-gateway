import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { RedisService } from '@/core/redis/redis.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  caldavAccounts,
  caldavCalendars,
  type CaldavAccount,
  type CaldavCalendar,
  type CaldavServerPreset,
} from '@/database/schema';
import { CalendarMeetingServiceClient } from '@/integrations/shared/calendar-meeting-service.client';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
import { CaldavConnectError, CaldavDiscoveryService } from './caldav-discovery.service';
import type {
  CaldavAccountDto,
  CaldavCalendarDto,
  CaldavCredentialsDto,
  DiscoveredCaldavAccount,
  DiscoveredCaldavCalendar,
} from './caldav.types';

const CONNECT_RATE_LIMIT = 10;
const CONNECT_RATE_WINDOW_SECONDS = 10 * 60;
const SKIP_BY_DEFAULT = /birthday|holiday|feiertag|subscri|contacts/i;

type DbTransaction = Parameters<Parameters<DrizzleService['db']['transaction']>[0]>[0];

@Injectable()
export class CaldavService {
  private readonly logger = new Logger(CaldavService.name);
  private readonly localRateBuckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly discovery: CaldavDiscoveryService,
    private readonly redis: RedisService,
    private readonly meetingService: CalendarMeetingServiceClient,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {}

  async createAccount(input: {
    userId: string;
    organizationId: string | null;
    preset: CaldavServerPreset;
    username: string;
    password: string;
    serverUrl?: string;
  }): Promise<CaldavAccountDto> {
    await this.assertWithinConnectLimit(input.userId);

    const username = input.username.trim();
    const password = this.normalizePassword(input.password);
    const discovered = await this.runDiscovery({
      preset: input.preset,
      username,
      password,
      serverUrl: input.serverUrl,
    });

    const hadAccounts = await this.hasAccounts(input.userId);
    const accountId = await this.drizzle.db.transaction(async (tx) => {
      const [account] = await tx
        .insert(caldavAccounts)
        .values({
          userId: input.userId,
          organizationId: input.organizationId,
          serverPreset: input.preset,
          serverUrl: discovered.serverUrl,
          principalUrl: discovered.principalUrl,
          calendarHomeUrl: discovered.calendarHomeUrl,
          username,
          passwordEncrypted: this.tokenEncryption.encrypt(password),
          email: discovered.email,
          displayName: discovered.displayName,
          status: 'active',
          lastError: null,
        })
        .onConflictDoUpdate({
          target: [caldavAccounts.userId, caldavAccounts.serverUrl, caldavAccounts.username],
          set: {
            organizationId: input.organizationId,
            serverPreset: input.preset,
            principalUrl: discovered.principalUrl,
            calendarHomeUrl: discovered.calendarHomeUrl,
            passwordEncrypted: this.tokenEncryption.encrypt(password),
            email: discovered.email,
            displayName: discovered.displayName,
            status: 'active',
            lastError: null,
          },
        })
        .returning({ id: caldavAccounts.id });

      await this.syncCalendars(tx, account.id, input.userId, discovered.calendars);
      return account.id;
    });

    if (!hadAccounts) this.integrationNotifications.notifyConnected(input.userId, 'caldav');
    void this.meetingService.registerWatch(input.userId, input.organizationId, 'caldav');

    return this.getAccountDto(input.userId, accountId);
  }

  async listAccounts(userId: string): Promise<{ accounts: CaldavAccountDto[] }> {
    const accounts = await this.drizzle.db
      .select()
      .from(caldavAccounts)
      .where(eq(caldavAccounts.userId, userId))
      .orderBy(asc(caldavAccounts.createdAt));
    if (accounts.length === 0) return { accounts: [] };

    const calendars = await this.drizzle.db
      .select()
      .from(caldavCalendars)
      .where(
        inArray(
          caldavCalendars.accountId,
          accounts.map((account) => account.id),
        ),
      )
      .orderBy(asc(caldavCalendars.createdAt));

    return {
      accounts: accounts.map((account) =>
        this.toAccountDto(
          account,
          calendars.filter((calendar) => calendar.accountId === account.id),
        ),
      ),
    };
  }

  async updateCalendars(input: {
    userId: string;
    organizationId: string | null;
    accountId: string;
    calendars: Array<{ id: string; syncEnabled?: boolean; isDefaultForWrites?: boolean }>;
  }): Promise<CaldavAccountDto> {
    const account = await this.getOwnedAccount(input.userId, input.accountId);
    const existing = await this.drizzle.db
      .select()
      .from(caldavCalendars)
      .where(eq(caldavCalendars.accountId, account.id));
    const byId = new Map(existing.map((calendar) => [calendar.id, calendar]));

    const newDefaults = input.calendars.filter((update) => update.isDefaultForWrites === true);
    if (newDefaults.length > 1) {
      throw new BadRequestException('Only one calendar can be the default for new events');
    }
    for (const update of input.calendars) {
      const calendar = byId.get(update.id);
      if (!calendar) {
        throw new BadRequestException(`Calendar ${update.id} does not belong to this account`);
      }
      if (update.isDefaultForWrites === true && calendar.readOnly) {
        throw new BadRequestException('A read-only calendar cannot be the default for new events');
      }
    }

    await this.drizzle.db.transaction(async (tx) => {
      if (newDefaults.length === 1) {
        await tx
          .update(caldavCalendars)
          .set({ isDefaultForWrites: false })
          .where(
            and(
              eq(caldavCalendars.userId, input.userId),
              eq(caldavCalendars.isDefaultForWrites, true),
            ),
          );
      }

      for (const update of input.calendars) {
        const values: Partial<Pick<CaldavCalendar, 'syncEnabled' | 'isDefaultForWrites'>> = {};
        if (update.syncEnabled !== undefined) values.syncEnabled = update.syncEnabled;
        if (update.isDefaultForWrites !== undefined) {
          values.isDefaultForWrites = update.isDefaultForWrites;
        }
        if (Object.keys(values).length === 0) continue;

        await tx
          .update(caldavCalendars)
          .set(values)
          .where(and(eq(caldavCalendars.id, update.id), eq(caldavCalendars.accountId, account.id)));
      }
    });

    void this.meetingService.registerWatch(
      input.userId,
      account.organizationId ?? input.organizationId,
      'caldav',
    );
    return this.getAccountDto(input.userId, account.id);
  }

  async reauthAccount(input: {
    userId: string;
    accountId: string;
    password: string;
  }): Promise<CaldavAccountDto> {
    await this.assertWithinConnectLimit(input.userId);
    const account = await this.getOwnedAccount(input.userId, input.accountId);
    const password = this.normalizePassword(input.password);

    const discovered = await this.runDiscovery({
      preset: account.serverPreset,
      username: account.username,
      password,
      // The stored URL is already resolved; reuse it rather than re-running
      // preset or email-domain discovery.
      serverUrl: account.serverUrl,
      exactServerUrl: true,
    });

    await this.drizzle.db.transaction(async (tx) => {
      await tx
        .update(caldavAccounts)
        .set({
          passwordEncrypted: this.tokenEncryption.encrypt(password),
          principalUrl: discovered.principalUrl,
          calendarHomeUrl: discovered.calendarHomeUrl,
          email: discovered.email ?? account.email,
          displayName: discovered.displayName ?? account.displayName,
          status: 'active',
          lastError: null,
        })
        .where(eq(caldavAccounts.id, account.id));
      await this.syncCalendars(tx, account.id, input.userId, discovered.calendars);
    });

    void this.meetingService.registerWatch(input.userId, account.organizationId, 'caldav');
    return this.getAccountDto(input.userId, account.id);
  }

  async deleteAccount(userId: string, accountId: string): Promise<{ success: true }> {
    const account = await this.getOwnedAccount(userId, accountId);
    await this.drizzle.db.delete(caldavAccounts).where(eq(caldavAccounts.id, account.id));

    void this.meetingService.cleanup(userId, 'caldav', { accountId: account.id });
    if (!(await this.hasAccounts(userId))) {
      this.integrationNotifications.notifyDisconnected(userId, 'caldav');
    }
    this.logger.log(`Disconnected CalDAV account ${account.id} for user ${userId}`);
    return { success: true };
  }

  async getStatus(
    userId: string,
  ): Promise<{ connected: boolean; accountCount: number; needsReauth: boolean }> {
    const accounts = await this.drizzle.db
      .select({ status: caldavAccounts.status })
      .from(caldavAccounts)
      .where(eq(caldavAccounts.userId, userId));

    return {
      connected: accounts.length > 0,
      accountCount: accounts.length,
      needsReauth: accounts.some((account) => account.status === 'needs_reauth'),
    };
  }

  async getCredentials(
    userId: string,
    accountId?: string,
  ): Promise<{ accounts: CaldavCredentialsDto[] }> {
    const conditions = [
      eq(caldavAccounts.userId, userId),
      inArray(caldavAccounts.status, ['active', 'needs_reauth']),
    ];
    if (accountId) conditions.push(eq(caldavAccounts.id, accountId));

    const accounts = await this.drizzle.db
      .select()
      .from(caldavAccounts)
      .where(and(...conditions));

    return {
      accounts: accounts.map((account) => ({
        id: account.id,
        serverUrl: account.serverUrl,
        principalUrl: account.principalUrl,
        calendarHomeUrl: account.calendarHomeUrl,
        username: account.username,
        password: this.tokenEncryption.decrypt(account.passwordEncrypted),
      })),
    };
  }

  private async runDiscovery(input: {
    preset: CaldavServerPreset;
    username: string;
    password: string;
    serverUrl?: string;
    exactServerUrl?: boolean;
  }): Promise<DiscoveredCaldavAccount> {
    try {
      return await this.discovery.discover({
        // Reauth replays the stored, already-resolved root URL as-is.
        preset: input.exactServerUrl ? 'generic' : input.preset,
        username: input.username,
        password: input.password,
        serverUrl: input.serverUrl,
        messagePreset: input.preset,
      });
    } catch (error) {
      if (error instanceof CaldavConnectError) {
        throw new BadRequestException({ error: { code: error.code, message: error.message } });
      }
      this.logger.error(
        `CalDAV discovery crashed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new BadRequestException({
        error: {
          code: 'unknown',
          message: 'Something went wrong connecting to the calendar server. Try again.',
        },
      });
    }
  }

  /** Upserts discovered calendars, drops ones the server no longer lists. */
  private async syncCalendars(
    tx: DbTransaction,
    accountId: string,
    userId: string,
    calendars: DiscoveredCaldavCalendar[],
  ): Promise<void> {
    const urls = calendars.map((calendar) => calendar.url);
    await tx
      .delete(caldavCalendars)
      .where(
        urls.length > 0
          ? and(eq(caldavCalendars.accountId, accountId), notInArray(caldavCalendars.url, urls))
          : eq(caldavCalendars.accountId, accountId),
      );

    for (const calendar of calendars) {
      await tx
        .insert(caldavCalendars)
        .values({
          accountId,
          userId,
          url: calendar.url,
          displayName: calendar.displayName,
          color: calendar.color,
          timezone: calendar.timezone,
          readOnly: calendar.readOnly,
          syncEnabled: this.defaultSyncEnabled(calendar),
          isDefaultForWrites: false,
        })
        .onConflictDoUpdate({
          target: [caldavCalendars.accountId, caldavCalendars.url],
          set: {
            displayName: calendar.displayName,
            color: calendar.color,
            timezone: calendar.timezone,
            readOnly: calendar.readOnly,
          },
        });
    }

    // A calendar that became read-only can't stay the write default.
    await tx
      .update(caldavCalendars)
      .set({ isDefaultForWrites: false })
      .where(
        and(
          eq(caldavCalendars.accountId, accountId),
          eq(caldavCalendars.readOnly, true),
          eq(caldavCalendars.isDefaultForWrites, true),
        ),
      );

    const [existingDefault] = await tx
      .select({ id: caldavCalendars.id })
      .from(caldavCalendars)
      .where(and(eq(caldavCalendars.userId, userId), eq(caldavCalendars.isDefaultForWrites, true)))
      .limit(1);
    if (existingDefault) return;

    const [firstWritable] = await tx
      .select({ id: caldavCalendars.id })
      .from(caldavCalendars)
      .where(and(eq(caldavCalendars.accountId, accountId), eq(caldavCalendars.readOnly, false)))
      .orderBy(asc(caldavCalendars.createdAt))
      .limit(1);
    if (firstWritable) {
      // Savepoint: a concurrent connect may win the one-default-per-user index.
      await tx
        .transaction(async (savepoint) => {
          await savepoint
            .update(caldavCalendars)
            .set({ isDefaultForWrites: true })
            .where(eq(caldavCalendars.id, firstWritable.id));
        })
        .catch(() => undefined);
    }
  }

  private defaultSyncEnabled(calendar: DiscoveredCaldavCalendar): boolean {
    if (!calendar.readOnly) return true;
    return !SKIP_BY_DEFAULT.test(`${calendar.displayName ?? ''} ${calendar.url}`);
  }

  /**
   * App-specific passwords are often pasted with the spaces Apple and Google
   * display between groups; dashes are part of the password and are kept.
   */
  private normalizePassword(password: string): string {
    return password.replace(/\s+/g, '');
  }

  private async hasAccounts(userId: string): Promise<boolean> {
    const [row] = await this.drizzle.db
      .select({ id: caldavAccounts.id })
      .from(caldavAccounts)
      .where(eq(caldavAccounts.userId, userId))
      .limit(1);
    return Boolean(row);
  }

  private async getOwnedAccount(userId: string, accountId: string): Promise<CaldavAccount> {
    const [account] = await this.drizzle.db
      .select()
      .from(caldavAccounts)
      .where(and(eq(caldavAccounts.id, accountId), eq(caldavAccounts.userId, userId)))
      .limit(1);
    if (!account) throw new NotFoundException('CalDAV account not found');
    return account;
  }

  private async getAccountDto(userId: string, accountId: string): Promise<CaldavAccountDto> {
    const account = await this.getOwnedAccount(userId, accountId);
    const calendars = await this.drizzle.db
      .select()
      .from(caldavCalendars)
      .where(eq(caldavCalendars.accountId, account.id))
      .orderBy(asc(caldavCalendars.createdAt));
    return this.toAccountDto(account, calendars);
  }

  private toAccountDto(account: CaldavAccount, calendars: CaldavCalendar[]): CaldavAccountDto {
    return {
      id: account.id,
      preset: account.serverPreset,
      serverUrl: account.serverUrl,
      username: account.username,
      email: account.email,
      displayName: account.displayName,
      status: account.status,
      lastError: account.lastError,
      lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
      calendars: calendars.map((calendar) => this.toCalendarDto(calendar)),
    };
  }

  private toCalendarDto(calendar: CaldavCalendar): CaldavCalendarDto {
    return {
      id: calendar.id,
      url: calendar.url,
      displayName: calendar.displayName,
      color: calendar.color,
      readOnly: calendar.readOnly,
      syncEnabled: calendar.syncEnabled,
      isDefaultForWrites: calendar.isDefaultForWrites,
      lastSyncAt: calendar.lastSyncAt?.toISOString() ?? null,
    };
  }

  private async assertWithinConnectLimit(userId: string): Promise<void> {
    const key = `caldav:connect:${userId}`;
    let allowed: boolean;

    if (this.redis.isAvailable()) {
      try {
        const result = await this.redis.consumeFixedWindow(
          key,
          CONNECT_RATE_LIMIT,
          CONNECT_RATE_WINDOW_SECONDS,
        );
        allowed = result.allowed;
      } catch {
        allowed = this.consumeLocalWindow(key);
      }
    } else {
      allowed = this.consumeLocalWindow(key);
    }

    if (!allowed) {
      throw new HttpException(
        {
          error: {
            code: 'rate_limited',
            message: 'Too many connection attempts. Wait a few minutes and try again.',
          },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private consumeLocalWindow(key: string): boolean {
    const now = Date.now();
    const bucket = this.localRateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.localRateBuckets.set(key, {
        count: 1,
        resetAt: now + CONNECT_RATE_WINDOW_SECONDS * 1000,
      });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= CONNECT_RATE_LIMIT;
  }
}
