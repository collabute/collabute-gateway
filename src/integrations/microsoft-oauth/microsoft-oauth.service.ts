import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { microsoftOAuthTokens, type MicrosoftOAuthToken } from '@/database/schema';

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

interface MicrosoftMobileOAuthState {
  provider: 'microsoft';
  userId: string;
  returnTo: 'mobile';
  nonce: string;
  signature: string;
}

@Injectable()
export class MicrosoftOAuthService {
  private readonly logger = new Logger(MicrosoftOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly tenantId: string;
  private readonly hmacSecret: string;
  private readonly appUrl: string;
  private readonly scopes = ['offline_access', 'User.Read', 'Calendars.ReadWrite'] as const;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
  ) {
    this.clientId = this.config.get('MICROSOFT_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('MICROSOFT_CLIENT_SECRET') ?? '';
    this.tenantId = this.config.get('MICROSOFT_TENANT_ID') ?? 'common';
    this.hmacSecret = this.config.get('INTERNAL_SERVICE_KEY') ?? '';
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
  }

  getConfigurationError(): string | null {
    const missing: string[] = [];
    if (!this.clientId) missing.push('MICROSOFT_CLIENT_ID');
    if (!this.clientSecret) missing.push('MICROSOFT_CLIENT_SECRET');
    if (!missing.length) return null;

    return `Microsoft OAuth is not configured. Missing ${missing.join(', ')}.`;
  }

  hasRequiredScopes(grantedScopeString: string | null | undefined): boolean {
    if (!grantedScopeString?.trim()) return false;

    const granted = new Set(grantedScopeString.split(/\s+/).filter(Boolean));
    return this.scopes.every((scope) => granted.has(scope));
  }

  getAuthUrl(userId: string, redirectUri: string): { url: string; state: string } {
    const state = Buffer.from(JSON.stringify({ userId, redirectUri, ts: Date.now() })).toString(
      'base64url',
    );

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: this.scopes.join(' '),
      prompt: 'select_account',
      state,
    });

    return {
      url: `${this.authorizationBaseUrl}/authorize?${params.toString()}`,
      state,
    };
  }

  getMobileAuthUrl(userId: string): { url: string; state: string } {
    if (!this.hmacSecret) {
      throw new Error('INTERNAL_SERVICE_KEY must be configured for mobile Microsoft OAuth');
    }

    const redirectUri = `${this.appUrl}/api/microsoft-oauth/oauth/callback`;
    const state = this.createMobileState(userId);
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: this.scopes.join(' '),
      prompt: 'select_account',
      state,
    });

    return {
      url: `${this.authorizationBaseUrl}/authorize?${params.toString()}`,
      state,
    };
  }

  async handleMobileCallback(code: string, stateParam: string): Promise<{ email?: string }> {
    const state = this.parseMobileState(stateParam);
    const redirectUri = `${this.appUrl}/api/microsoft-oauth/oauth/callback`;
    const tokens = await this.exchangeCode(code, redirectUri);
    const email = await this.getEmail(tokens.access_token);
    await this.saveTokens(state.userId, tokens, email ?? undefined);
    return { email: email ?? undefined };
  }

  async exchangeCode(code: string, redirectUri: string): Promise<MicrosoftTokenResponse> {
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
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      this.logger.error(`Microsoft token exchange failed: ${error}`);
      throw new Error(`Microsoft token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<MicrosoftTokenResponse>;
  }

  async saveTokens(
    userId: string,
    tokens: MicrosoftTokenResponse,
    email?: string,
  ): Promise<void> {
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
          accessToken: tokens.access_token,
          ...(tokens.refresh_token && { refreshToken: tokens.refresh_token }),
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
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt,
      scopes: tokens.scope,
      email,
    });
  }

  async getAccessToken(userId: string): Promise<string | null> {
    const [record] = await this.drizzle.db
      .select()
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return null;

    const isExpired = record.expiresAt.getTime() < Date.now() + 5 * 60 * 1000;
    if (!isExpired) return record.accessToken;

    try {
      const response = await fetch(this.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: record.refreshToken,
          grant_type: 'refresh_token',
          scope: this.scopes.join(' '),
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        this.logger.error(`Microsoft token refresh failed for user ${userId}: ${error}`);
        await this.disconnect(userId);
        return null;
      }

      const tokens = (await response.json()) as MicrosoftTokenResponse;
      await this.drizzle.db
        .update(microsoftOAuthTokens)
        .set({
          accessToken: tokens.access_token,
          ...(tokens.refresh_token && { refreshToken: tokens.refresh_token }),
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
      })
      .from(microsoftOAuthTokens)
      .where(eq(microsoftOAuthTokens.userId, userId))
      .limit(1);

    if (!record) return { connected: false };

    const needsReauth = !this.hasRequiredScopes(record.scopes);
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

  private createMobileState(userId: string): string {
    const nonce = randomBytes(16).toString('hex');
    const payload = `microsoft:${userId}:mobile:${nonce}`;
    const signature = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
    const state: MicrosoftMobileOAuthState = {
      provider: 'microsoft',
      userId,
      returnTo: 'mobile',
      nonce,
      signature,
    };
    return Buffer.from(JSON.stringify(state)).toString('base64url');
  }

  private parseMobileState(stateParam: string): MicrosoftMobileOAuthState {
    const decoded = Buffer.from(stateParam, 'base64url').toString('utf-8');
    const state = JSON.parse(decoded) as Partial<MicrosoftMobileOAuthState>;
    if (
      state.provider !== 'microsoft' ||
      state.returnTo !== 'mobile' ||
      !state.userId ||
      !state.nonce ||
      !state.signature
    ) {
      throw new Error('Invalid Microsoft OAuth state');
    }

    const payload = `microsoft:${state.userId}:mobile:${state.nonce}`;
    const expected = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
    const actualBuffer = Buffer.from(state.signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      throw new Error('Invalid Microsoft OAuth state signature');
    }

    return state as MicrosoftMobileOAuthState;
  }
}
