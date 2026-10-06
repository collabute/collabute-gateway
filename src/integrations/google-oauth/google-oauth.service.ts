import { Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { googleOAuthTokens, type GoogleOAuthToken } from '@/database/schema';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

interface GoogleUserInfo {
  email: string;
  verified_email: boolean;
  name?: string;
  picture?: string;
}

type GoogleHostedOAuthReturnTarget = 'mobile' | 'web';
type GoogleOAuthClientKind = 'desktop' | 'hosted' | 'calendar';

interface GoogleOAuthClientCredentials {
  clientId: string;
  clientSecret: string;
}

interface GoogleHostedOAuthState {
  provider: 'google';
  userId: string;
  organizationId?: string;
  returnTo: GoogleHostedOAuthReturnTarget;
  nonce: string;
  signature: string;
}

@Injectable()
export class GoogleOAuthService {
  private readonly logger = new Logger(GoogleOAuthService.name);
  private readonly desktopClient: GoogleOAuthClientCredentials;
  // The legacy hosted client remains necessary to refresh tokens issued before
  // Calendar moved to its own web OAuth client.
  private readonly hostedClient: GoogleOAuthClientCredentials;
  private readonly calendarHostedClient: GoogleOAuthClientCredentials;
  private readonly hmacSecret: string;
  private readonly appUrl: string;
  private readonly scopes = [
    'https://www.googleapis.com/auth/calendar.events.readonly',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/contacts.readonly',
  ] as const;

  hasRequiredScopes(grantedScopeString: string | null | undefined): boolean {
    if (!grantedScopeString?.trim()) {
      return false;
    }

    const granted = new Set(grantedScopeString.split(/\s+/).filter(Boolean));
    return this.scopes.every((scope) => granted.has(scope));
  }

  getRequiredScopes(): readonly string[] {
    return this.scopes;
  }

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly integrationNotifications: IntegrationNotificationService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {
    this.desktopClient = {
      clientId: this.config.get('GOOGLE_CLIENT_ID') ?? '',
      clientSecret: this.config.get('GOOGLE_CLIENT_SECRET') ?? '',
    };
    const webClientId = this.config.get('GOOGLE_WEB_CLIENT_ID');
    const webClientSecret = this.config.get('GOOGLE_WEB_CLIENT_SECRET');
    const hasCompleteWebCredentials = Boolean(webClientId && webClientSecret);
    if ((webClientId || webClientSecret) && !hasCompleteWebCredentials) {
      this.logger.warn(
        'Ignoring incomplete hosted Google OAuth credentials; both GOOGLE_WEB_CLIENT_ID and GOOGLE_WEB_CLIENT_SECRET are required.',
      );
    }
    // Keep existing deployments compatible until both web credentials are
    // configured, while preventing a partial web configuration from mixing
    // credentials from different Google OAuth clients.
    this.hostedClient = hasCompleteWebCredentials
      ? { clientId: webClientId!, clientSecret: webClientSecret! }
      : this.desktopClient;

    const calendarWebClientId = this.config.get('GOOGLE_CALENDAR_WEB_CLIENT_ID');
    const calendarWebClientSecret = this.config.get('GOOGLE_CALENDAR_WEB_CLIENT_SECRET');
    const hasCompleteCalendarCredentials = Boolean(calendarWebClientId && calendarWebClientSecret);
    if ((calendarWebClientId || calendarWebClientSecret) && !hasCompleteCalendarCredentials) {
      this.logger.warn(
        'Ignoring incomplete Calendar Google OAuth credentials; both GOOGLE_CALENDAR_WEB_CLIENT_ID and GOOGLE_CALENDAR_WEB_CLIENT_SECRET are required.',
      );
    }
    // New hosted Calendar grants use their dedicated client. Fall back to the
    // legacy hosted client until both Calendar credentials are configured.
    this.calendarHostedClient = hasCompleteCalendarCredentials
      ? { clientId: calendarWebClientId!, clientSecret: calendarWebClientSecret! }
      : this.hostedClient;
    this.hmacSecret = this.config.get('INTERNAL_SERVICE_KEY') ?? '';
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
  }

  /**
   * Generate OAuth authorization URL
   * @param userId User ID to include in state
   * @param redirectUri Localhost redirect URI from desktop app (e.g., http://127.0.0.1:PORT/callback)
   */
  getAuthUrl(userId: string, redirectUri: string): { url: string; state: string } {
    const state = Buffer.from(JSON.stringify({ userId, redirectUri, ts: Date.now() })).toString(
      'base64url',
    );

    const params = new URLSearchParams({
      client_id: this.desktopClient.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: this.scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;

    this.logger.debug(`Generated auth URL for user ${userId} with redirect ${redirectUri}`);
    return { url, state };
  }

  getHostedAuthUrl(
    userId: string,
    returnTo: GoogleHostedOAuthReturnTarget,
    organizationId?: string,
  ): { url: string; state: string } {
    if (!this.hmacSecret) {
      throw new Error('INTERNAL_SERVICE_KEY must be configured for hosted Google OAuth');
    }

    const redirectUri = `${this.appUrl}/api/google-oauth/oauth/callback`;
    const state = this.createHostedState(userId, returnTo, organizationId);

    const params = new URLSearchParams({
      client_id: this.calendarHostedClient.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: this.scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    return { url, state };
  }

  getMobileAuthUrl(userId: string, organizationId?: string): { url: string; state: string } {
    return this.getHostedAuthUrl(userId, 'mobile', organizationId);
  }

  getHostedReturnTarget(stateParam: string): GoogleHostedOAuthReturnTarget {
    return this.parseHostedState(stateParam).returnTo;
  }

  async handleHostedCallback(
    code: string,
    stateParam: string,
  ): Promise<{ email?: string; returnTo: GoogleHostedOAuthReturnTarget }> {
    const state = this.parseHostedState(stateParam);
    const redirectUri = `${this.appUrl}/api/google-oauth/oauth/callback`;
    const tokens = await this.exchangeCode(code, redirectUri, 'calendar');

    let email: string | undefined;
    try {
      const userInfo = await this.getUserInfo(tokens.access_token);
      email = userInfo.email;
    } catch (error) {
      this.logger.warn(
        `Google user info unavailable for user ${state.userId}; continuing without email: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    await this.saveTokens(state.userId, tokens, email, 'calendar');
    void this.activateMeetingServiceCalendar(state.userId, state.organizationId);
    return { email, returnTo: state.returnTo };
  }

  async handleMobileCallback(code: string, stateParam: string): Promise<{ email?: string }> {
    const result = await this.handleHostedCallback(code, stateParam);
    if (result.returnTo !== 'mobile') {
      throw new Error('Invalid Google OAuth return target');
    }
    return { email: result.email };
  }

  /**
   * Exchange authorization code for tokens
   * @param code Authorization code from Google
   * @param redirectUri Must match the redirect_uri used in the auth request
   */
  async exchangeCode(
    code: string,
    redirectUri: string,
    clientKind: GoogleOAuthClientKind = 'desktop',
  ): Promise<GoogleTokenResponse> {
    const client = this.getOAuthClient(clientKind);
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'GOOGLE_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        requestId: response.headers.get('x-request-id') ?? null,
        route: '/token',
      });
      throw new Error(`Token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<GoogleTokenResponse>;
  }

  private createHostedState(
    userId: string,
    returnTo: GoogleHostedOAuthReturnTarget,
    organizationId?: string,
  ): string {
    const nonce = randomBytes(16).toString('hex');
    const payload = this.hostedStatePayload(userId, returnTo, nonce, organizationId);
    const signature = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
    const state: GoogleHostedOAuthState = {
      provider: 'google',
      userId,
      ...(organizationId ? { organizationId } : {}),
      returnTo,
      nonce,
      signature,
    };
    return Buffer.from(JSON.stringify(state)).toString('base64url');
  }

  private parseHostedState(stateParam: string): GoogleHostedOAuthState {
    const decoded = Buffer.from(stateParam, 'base64url').toString('utf-8');
    const state = JSON.parse(decoded) as Partial<GoogleHostedOAuthState>;
    if (
      state.provider !== 'google' ||
      (state.returnTo !== 'mobile' && state.returnTo !== 'web') ||
      !state.userId ||
      !state.nonce ||
      !state.signature
    ) {
      throw new Error('Invalid Google OAuth state');
    }

    const payload = this.hostedStatePayload(
      state.userId,
      state.returnTo,
      state.nonce,
      state.organizationId,
    );
    const expected = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
    const actualBuffer = Buffer.from(state.signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) {
      throw new Error('Invalid Google OAuth state signature');
    }

    return state as GoogleHostedOAuthState;
  }

  private hostedStatePayload(
    userId: string,
    returnTo: GoogleHostedOAuthReturnTarget,
    nonce: string,
    organizationId?: string,
  ): string {
    // Preserve the existing mobile signature when no organization was present
    // so an in-flight native authorization remains valid across deployment.
    if (!organizationId) return `google:${userId}:${returnTo}:${nonce}`;
    return `google:${userId}:${organizationId}:${returnTo}:${nonce}`;
  }

  /**
   * Get user info from access token
   */
  async getUserInfo(accessToken: string): Promise<GoogleUserInfo> {
    const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to get user info: ${response.status}`);
    }

    return response.json() as Promise<GoogleUserInfo>;
  }

  /**
   * Save tokens to database
   */
  async saveTokens(
    userId: string,
    tokens: GoogleTokenResponse,
    email?: string,
    clientKind: GoogleOAuthClientKind = 'desktop',
  ): Promise<void> {
    const db = this.drizzle.db;
    const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);

    // Check if tokens already exist for this user
    const existing = await db
      .select({ id: googleOAuthTokens.id })
      .from(googleOAuthTokens)
      .where(eq(googleOAuthTokens.userId, userId))
      .limit(1);

    if (existing.length > 0) {
      // Update existing tokens
      await db
        .update(googleOAuthTokens)
        .set({
          accessToken: this.tokenEncryption.encrypt(tokens.access_token),
          ...(tokens.refresh_token && {
            refreshToken: this.tokenEncryption.encrypt(tokens.refresh_token),
          }),
          expiresAt,
          scopes: tokens.scope,
          clientKind,
          ...(email && { email }),
        })
        .where(eq(googleOAuthTokens.userId, userId));

      this.logger.log(`Updated tokens for user ${userId}`);
    } else {
      // Insert new tokens
      if (!tokens.refresh_token) {
        throw new Error('Refresh token is required for new connections');
      }

      await db.insert(googleOAuthTokens).values({
        userId,
        accessToken: this.tokenEncryption.encrypt(tokens.access_token),
        refreshToken: this.tokenEncryption.encrypt(tokens.refresh_token),
        expiresAt,
        scopes: tokens.scope,
        clientKind,
        email,
      });

      this.integrationNotifications.notifyConnected(userId, 'google');
      this.logger.log(`Saved new tokens for user ${userId}`);
    }
  }

  /**
   * Get a valid access token, refreshing if needed
   */
  async getAccessToken(userId: string): Promise<string | null> {
    const db = this.drizzle.db;

    const [record] = await db
      .select()
      .from(googleOAuthTokens)
      .where(eq(googleOAuthTokens.userId, userId))
      .limit(1);

    if (!record) {
      this.logger.debug(`No tokens found for user ${userId}`);
      return null;
    }

    // Check if token is expired (with 5 minute buffer)
    const isExpired = record.expiresAt.getTime() < Date.now() + 5 * 60 * 1000;

    if (!isExpired) {
      return this.tokenEncryption.decryptStored(record.accessToken);
    }

    // Refresh the token
    this.logger.debug(`Refreshing expired token for user ${userId}`);

    try {
      const client = this.getOAuthClient(record.clientKind);
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: client.clientId,
          client_secret: client.clientSecret,
          refresh_token: this.tokenEncryption.decryptStored(record.refreshToken),
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        this.logger.error({
          code: 'GOOGLE_TOKEN_REFRESH_FAILED',
          status: response.status,
          requestId: response.headers.get('x-request-id') ?? null,
          route: '/token',
        });

        // If refresh fails, the connection is invalid
        await this.disconnect(userId);
        return null;
      }

      const tokens = (await response.json()) as GoogleTokenResponse;
      const expiresAt = new Date(Date.now() + tokens.expires_in * 1000);

      // Update the tokens in database
      await db
        .update(googleOAuthTokens)
        .set({
          accessToken: this.tokenEncryption.encrypt(tokens.access_token),
          expiresAt,
          ...(tokens.scope ? { scopes: tokens.scope } : {}),
        })
        .where(eq(googleOAuthTokens.userId, userId));

      this.logger.debug(`Refreshed token for user ${userId}`);
      return tokens.access_token;
    } catch (error) {
      this.logger.error(`Failed to refresh token for user ${userId}:`, error);
      return null;
    }
  }

  private getOAuthClient(clientKind: string | null | undefined): GoogleOAuthClientCredentials {
    if (clientKind === 'calendar') return this.calendarHostedClient;
    return clientKind === 'hosted' ? this.hostedClient : this.desktopClient;
  }

  /**
   * Check if user has a valid connection
   */
  async isConnected(userId: string): Promise<{
    connected: boolean;
    email?: string;
    needsReauth?: boolean;
  }> {
    const db = this.drizzle.db;

    const [record] = await db
      .select({
        email: googleOAuthTokens.email,
        expiresAt: googleOAuthTokens.expiresAt,
        scopes: googleOAuthTokens.scopes,
      })
      .from(googleOAuthTokens)
      .where(eq(googleOAuthTokens.userId, userId))
      .limit(1);

    if (!record) {
      return { connected: false };
    }

    const needsReauth = !this.hasRequiredScopes(record.scopes);

    if (!record.email) {
      const recoveredEmail = await this.recoverMissingEmail(userId);
      if (recoveredEmail) {
        return { connected: true, email: recoveredEmail, needsReauth };
      }
    }

    return {
      connected: true,
      email: record.email ?? undefined,
      needsReauth,
    };
  }

  /**
   * Disconnect (remove tokens) and clean up calendar data in meeting-service
   */
  async disconnect(userId: string): Promise<void> {
    const db = this.drizzle.db;

    await db.delete(googleOAuthTokens).where(eq(googleOAuthTokens.userId, userId));

    // Calendar cleanup is non-critical and should not block disconnect UX.
    void this.cleanupMeetingServiceData(userId);

    this.integrationNotifications.notifyDisconnected(userId, 'google');
    this.logger.log(`Disconnected Google account for user ${userId}`);
  }

  /**
   * Notify meeting-service to activate calendar watch/sync registration for this user
   */
  async activateMeetingServiceCalendar(
    userId: string,
    organizationId?: string | null,
  ): Promise<void> {
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (internalKey) {
        headers['x-internal-service-key'] = internalKey;
      }

      const response = await fetch(`${meetingServiceUrl}/calendar/internal/register-watch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          userId,
          organizationId: organizationId ?? undefined,
          provider: 'google',
        }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service calendar activation failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(`Failed to activate meeting-service calendar for user ${userId}:`, error);
    }
  }

  /**
   * Notify meeting-service to remove calendar data for this user
   */
  private async cleanupMeetingServiceData(userId: string): Promise<void> {
    const meetingServiceUrl = this.config.get('MEETING_SERVICE_URL') ?? 'http://localhost:3001';
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-user-id': userId,
      };
      if (internalKey) {
        headers['x-internal-service-key'] = internalKey;
      }

      const response = await fetch(`${meetingServiceUrl}/calendar/internal/cleanup`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ userId, provider: 'google' }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service calendar cleanup failed: ${response.status}`);
      }
    } catch (error) {
      // Non-critical: log but don't fail the disconnect
      this.logger.warn(
        `Failed to clean up meeting-service calendar data for user ${userId}:`,
        error,
      );
    }
  }

  /** All userIds with a stored Google connection, for the proactive health-check cron. */
  async listConnectedUserIds(): Promise<string[]> {
    const rows = await this.drizzle.db
      .select({ userId: googleOAuthTokens.userId })
      .from(googleOAuthTokens);

    return rows.map((row) => row.userId);
  }

  /**
   * Get stored token record (for status checks)
   */
  async getTokenRecord(userId: string): Promise<GoogleOAuthToken | null> {
    const db = this.drizzle.db;

    const [record] = await db
      .select()
      .from(googleOAuthTokens)
      .where(eq(googleOAuthTokens.userId, userId))
      .limit(1);

    return record ?? null;
  }

  private async recoverMissingEmail(userId: string): Promise<string | null> {
    const accessToken = await this.getAccessToken(userId);
    if (!accessToken) {
      return null;
    }

    try {
      const userInfo = await this.getUserInfo(accessToken);
      if (!userInfo.email) {
        return null;
      }

      await this.drizzle.db
        .update(googleOAuthTokens)
        .set({ email: userInfo.email })
        .where(eq(googleOAuthTokens.userId, userId));

      this.logger.log(`Recovered missing Google email for user ${userId}`);
      return userInfo.email;
    } catch (error) {
      this.logger.warn(
        `Failed to recover Google email for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
