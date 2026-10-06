import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  calendarSyncState,
  microsoftOAuthStates,
  microsoftOAuthTokens,
  type MicrosoftOAuthToken,
} from '@/database/schema';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
import { generateOAuthState, hashOAuthSecret } from '@/integrations/shared/oauth-state.util';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DESKTOP_COMPLETION_URI = 'collabute://integrations/outlook/complete';
const MOBILE_COMPLETION_URI = 'collabute-mobile://integrations/oauth-complete';
const MICROSOFT_CALENDAR_NOT_ACCESSIBLE_ERROR = 'calendar_not_accessible';
const CALENDAR_ACCESS_UNAVAILABLE_ERROR = 'calendar_unavailable';
const DISABLED_WATCH_STATUS = 'disabled';

class MicrosoftCalendarAccessError extends Error {
  constructor(
    public readonly code: typeof MICROSOFT_CALENDAR_NOT_ACCESSIBLE_ERROR,
    message: string,
  ) {
    super(message);
    this.name = 'MicrosoftCalendarAccessError';
  }
}

interface MicrosoftTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

interface MicrosoftUserInfo {
  mail?: string | null;
  userPrincipalName?: string | null;
  displayName?: string | null;
}

type MicrosoftOAuthReturnTarget = 'desktop' | 'mobile' | 'web';

@Injectable()
export class MicrosoftOAuthService {
  private readonly logger = new Logger(MicrosoftOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly tenantId: string;
  private readonly appUrl: string;
  private readonly frontendUrl: string;
  private readonly scopes = ['offline_access', 'User.Read', 'Calendars.ReadWrite'] as const;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.clientId = this.config.get('MICROSOFT_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('MICROSOFT_CLIENT_SECRET') ?? '';
    this.tenantId = this.config.get('MICROSOFT_TENANT_ID') ?? 'common';
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
    this.frontendUrl = this.config.get('FRONTEND_URL') ?? 'http://localhost:3000';
  }

  getConfigurationError(): string | null {
    const missing: string[] = [];
    if (!this.clientId) missing.push('MICROSOFT_CLIENT_ID');
    if (!this.clientSecret) missing.push('MICROSOFT_CLIENT_SECRET');
    if (!missing.length) return null;

    return `Microsoft OAuth is not configured. Missing ${missing.join(', ')}.`;
  }

  hasRequiredScopes(
    grantedScopeString: string | null | undefined,
    hasRefreshToken: boolean,
  ): boolean {
    if (!grantedScopeString?.trim()) return false;

    const granted = new Set(grantedScopeString.split(/\s+/).filter(Boolean));
    return (
      this.scopes
        .filter((scope) => scope !== 'offline_access')
        .every((scope) => granted.has(scope)) && hasRefreshToken
    );
  }

  async getAuthUrl(
    userId: string,
    organizationId?: string | null,
    returnUri = DESKTOP_COMPLETION_URI,
  ): Promise<{ url: string; state: string }> {
    return this.createAuthUrl({
      userId,
      organizationId,
      returnTo: 'desktop',
      returnUri,
    });
  }

  async getMobileAuthUrl(
    userId: string,
    organizationId?: string | null,
  ): Promise<{ url: string; state: string }> {
    return this.createAuthUrl({
      userId,
      organizationId,
      returnTo: 'mobile',
      returnUri: MOBILE_COMPLETION_URI,
    });
  }

  async getWebAuthUrl(
    userId: string,
    organizationId?: string | null,
  ): Promise<{ url: string; state: string }> {
    return this.createAuthUrl({
      userId,
      organizationId,
      returnTo: 'web',
      returnUri: `${this.trimTrailingSlash(this.frontendUrl)}/app/integrations`,
    });
  }

  async handleOAuthCallback(input: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<string> {
    if (!input.state) {
      return this.completeRedirect(DESKTOP_COMPLETION_URI, 'error', 'missing_params');
    }

    const [stateRow] = await this.drizzle.db
      .select()
      .from(microsoftOAuthStates)
      .where(
        and(
          eq(microsoftOAuthStates.stateHash, hashOAuthSecret(input.state)),
          isNull(microsoftOAuthStates.consumedAt),
          gt(microsoftOAuthStates.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!stateRow) {
      return this.completeRedirect(DESKTOP_COMPLETION_URI, 'error', 'expired_or_invalid_state');
    }

    await this.drizzle.db
      .update(microsoftOAuthStates)
      .set({ consumedAt: new Date() })
      .where(eq(microsoftOAuthStates.id, stateRow.id));

    if (input.error) {
      return this.completeRedirect(stateRow.returnUri, 'error', input.error);
    }

    if (!input.code) {
      return this.completeRedirect(stateRow.returnUri, 'error', 'missing_params');
    }

    try {
      const codeVerifier = this.tokenEncryption.decrypt(stateRow.codeVerifierEncrypted);
      const tokens = await this.exchangeCode(input.code, {
        redirectUri: stateRow.redirectUri,
        codeVerifier,
      });
      const email = await this.getEmail(tokens.access_token);
      await this.assertCalendarAccess(tokens.access_token);
      await this.saveTokens(stateRow.userId, tokens, email ?? undefined);
      void this.activateMeetingServiceCalendar(stateRow.userId, stateRow.organizationId);

      return this.completeRedirect(stateRow.returnUri, 'success');
    } catch (error) {
      if (error instanceof MicrosoftCalendarAccessError) {
        this.logger.warn(
          `Microsoft OAuth callback rejected account without calendar access: ${error.message}`,
        );
        return this.completeRedirect(stateRow.returnUri, 'error', error.code);
      }

      this.logger.error(`Microsoft OAuth callback failed: ${String(error)}`);
      return this.completeRedirect(stateRow.returnUri, 'error', 'oauth_exchange_failed');
    }
  }

  async exchangeCode(
    code: string,
    options: { redirectUri: string; codeVerifier?: string },
  ): Promise<MicrosoftTokenResponse> {
    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: options.redirectUri,
        ...(options.codeVerifier ? { code_verifier: options.codeVerifier } : {}),
      }),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'MICROSOFT_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        requestId: response.headers.get('request-id') ?? null,
        route: '/oauth2/v2.0/token',
      });
      throw new Error(`Microsoft token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<MicrosoftTokenResponse>;
  }

  async saveTokens(userId: string, tokens: MicrosoftTokenResponse, email?: string): Promise<void> {
    const db = this.drizzle.db;
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);
    const existing = await db
      .select({ id: microsoftOAuthTokens.id })
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(microsoftOAuthTokens)
        .set({
          accessToken: this.tokenEncryption.encrypt(tokens.access_token),
          ...(tokens.refresh_token && {
            refreshToken: this.tokenEncryption.encrypt(tokens.refresh_token),
          }),
          expiresAt,
          scopes: tokens.scope,
          ...(email && { email }),
        })
        .where(eq(microsoftOAuthTokens.userId, userId));
      return;
    }

    if (!tokens.refresh_token) {
      throw new Error('Refresh token is required for new Microsoft connections');
    }

    await db.insert(microsoftOAuthTokens).values({
      userId,
      accessToken: this.tokenEncryption.encrypt(tokens.access_token),
      refreshToken: this.tokenEncryption.encrypt(tokens.refresh_token),
      expiresAt,
      scopes: tokens.scope,
      email,
    });

    this.integrationNotifications.notifyConnected(userId, 'microsoft');
  }

  async getAccessToken(userId: string): Promise<string | null> {
    const [record] = await this.drizzle.db
      .select()
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return null;

    const isExpired = record.expiresAt.getTime() < Date.now() + 5 * 60 * 1000;
    if (!isExpired) return this.tokenEncryption.decryptStored(record.accessToken);

    try {
      const response = await fetch(this.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: this.tokenEncryption.decryptStored(record.refreshToken),
          grant_type: 'refresh_token',
          scope: this.scopes.join(' '),
        }),
      });

      if (!response.ok) {
        this.logger.error({
          code: 'MICROSOFT_TOKEN_REFRESH_FAILED',
          status: response.status,
          requestId: response.headers.get('request-id') ?? null,
          route: '/oauth2/v2.0/token',
        });
        await this.disconnect(userId);
        return null;
      }

      const tokens = (await response.json()) as MicrosoftTokenResponse;
      await this.drizzle.db
        .update(microsoftOAuthTokens)
        .set({
          accessToken: this.tokenEncryption.encrypt(tokens.access_token),
          ...(tokens.refresh_token && {
            refreshToken: this.tokenEncryption.encrypt(tokens.refresh_token),
          }),
          expiresAt: new Date(Date.now() + tokens.expires_in * 1000),
          ...(tokens.scope ? { scopes: tokens.scope } : {}),
        })
        .where(eq(microsoftOAuthTokens.userId, userId));

      return tokens.access_token;
    } catch (error) {
      this.logger.error(`Failed to refresh Microsoft token for user ${userId}:`, error);
      return null;
    }
  }

  async isConnected(userId: string): Promise<{
    connected: boolean;
    email?: string;
    needsReauth?: boolean;
  }> {
    const [record] = await this.drizzle.db
      .select({
        email: microsoftOAuthTokens.email,
        scopes: microsoftOAuthTokens.scopes,
        refreshToken: microsoftOAuthTokens.refreshToken,
      })
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return { connected: false };

    const [syncState] = await this.drizzle.db
      .select({
        watchStatus: calendarSyncState.watchStatus,
        lastError: calendarSyncState.lastError,
      })
      .from(calendarSyncState)
      .where(and(eq(calendarSyncState.userId, userId), eq(calendarSyncState.provider, 'outlook')))
      .limit(1);
    const calendarAccessUnavailable =
      syncState?.watchStatus === DISABLED_WATCH_STATUS ||
      Boolean(syncState?.lastError?.includes(CALENDAR_ACCESS_UNAVAILABLE_ERROR));
    const needsReauth =
      !this.hasRequiredScopes(record.scopes, Boolean(record.refreshToken)) ||
      calendarAccessUnavailable;
    if (!record.email) {
      const recoveredEmail = await this.recoverMissingEmail(userId);
      if (recoveredEmail) return { connected: true, email: recoveredEmail, needsReauth };
    }

    return {
      connected: true,
      email: record.email ?? undefined,
      needsReauth,
    };
  }

  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db
      .delete(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId));

    void this.cleanupMeetingServiceData(userId);
    this.integrationNotifications.notifyDisconnected(userId, 'microsoft');
    this.logger.log(`Disconnected Microsoft account for user ${userId}`);
  }

  async activateMeetingServiceCalendar(
    userId: string,
    organizationId?: string | null,
  ): Promise<void> {
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (internalKey) headers['x-internal-service-key'] = internalKey;

      const response = await fetch(`${meetingServiceUrl}/calendar/internal/register-watch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId,
          organizationId: organizationId ?? undefined,
          provider: 'outlook',
        }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service Outlook activation failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(`Failed to activate Outlook calendar for user ${userId}:`, error);
    }
  }

  /** All userIds with a stored Microsoft connection, for the proactive health-check cron. */
  async listConnectedUserIds(): Promise<string[]> {
    const rows = await this.drizzle.db
      .select({ userId: microsoftOAuthTokens.userId })
      .from(microsoftOAuthTokens);

    return rows.map((row) => row.userId);
  }

  async getTokenRecord(userId: string): Promise<MicrosoftOAuthToken | null> {
    const [record] = await this.drizzle.db
      .select()
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    return record ?? null;
  }

  async getUserInfo(accessToken: string): Promise<MicrosoftUserInfo> {
    const response = await fetch(
      'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName',
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    if (!response.ok) {
      throw new Error(`Failed to get Microsoft user info: ${response.status}`);
    }

    return response.json() as Promise<MicrosoftUserInfo>;
  }

  private get authorizationBaseUrl(): string {
    return `https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0`;
  }

  private get tokenUrl(): string {
    return `${this.authorizationBaseUrl}/token`;
  }

  private async getEmail(accessToken: string): Promise<string | null> {
    try {
      const userInfo = await this.getUserInfo(accessToken);
      return userInfo.mail ?? userInfo.userPrincipalName ?? null;
    } catch (error) {
      this.logger.warn(
        `Microsoft user info unavailable; continuing without email: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private async assertCalendarAccess(accessToken: string): Promise<void> {
    const response = await fetch('https://graph.microsoft.com/v1.0/me/calendars?$top=1', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (response.ok) return;

    if (response.status === 401 || response.status === 403) {
      throw new MicrosoftCalendarAccessError(
        MICROSOFT_CALENDAR_NOT_ACCESSIBLE_ERROR,
        `Calendar access probe failed with ${response.status}`,
      );
    }

    throw new Error(
      `Microsoft calendar access probe failed code=MICROSOFT_CALENDAR_PROBE_FAILED status=${response.status}`,
    );
  }

  private async recoverMissingEmail(userId: string): Promise<string | null> {
    const accessToken = await this.getAccessToken(userId);
    if (!accessToken) return null;

    const email = await this.getEmail(accessToken);
    if (!email) return null;

    await this.drizzle.db
      .update(microsoftOAuthTokens)
      .set({ email })
      .where(eq(microsoftOAuthTokens.userId, userId));

    return email;
  }

  private async cleanupMeetingServiceData(userId: string): Promise<void> {
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-user-id': userId,
      };
      if (internalKey) headers['x-internal-service-key'] = internalKey;

      const response = await fetch(`${meetingServiceUrl}/calendar/internal/cleanup`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ userId, provider: 'outlook' }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service Outlook cleanup failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(`Failed to clean up Outlook calendar data for user ${userId}:`, error);
    }
  }

  private async createAuthUrl(input: {
    userId: string;
    organizationId?: string | null;
    returnTo: MicrosoftOAuthReturnTarget;
    returnUri: string;
  }): Promise<{ url: string; state: string }> {
    const redirectUri = `${this.trimTrailingSlash(this.appUrl)}/api/microsoft-oauth/oauth/callback`;
    const codeVerifier = randomBytes(48).toString('base64url');
    const state = generateOAuthState();

    await this.drizzle.db.insert(microsoftOAuthStates).values({
      stateHash: hashOAuthSecret(state),
      userId: input.userId,
      organizationId: input.organizationId ?? null,
      codeVerifierEncrypted: this.tokenEncryption.encrypt(codeVerifier),
      redirectUri,
      returnTo: input.returnTo,
      returnUri: input.returnUri,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: this.scopes.join(' '),
      prompt: 'select_account',
      state,
      code_challenge: this.base64UrlSha256(codeVerifier),
      code_challenge_method: 'S256',
    });

    return {
      url: `${this.authorizationBaseUrl}/authorize?${params.toString()}`,
      state,
    };
  }

  private completeRedirect(returnUri: string, status: 'success' | 'error', error?: string): string {
    const separator = returnUri.includes('?') ? '&' : '?';
    const params = new URLSearchParams({ provider: 'microsoft', status });
    if (error) params.set('error', error);
    return `${returnUri}${separator}${params.toString()}`;
  }

  private base64UrlSha256(value: string): string {
    return createHash('sha256').update(value).digest('base64url');
  }

  private trimTrailingSlash(value: string): string {
    return value.replace(/\/+$/, '');
  }
}
