import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';
import { googleOAuthTokens, type GoogleOAuthToken } from '@/database/schema';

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

@Injectable()
export class GoogleOAuthService {
  private readonly logger = new Logger(GoogleOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scopes = [
    'https://www.googleapis.com/auth/calendar.events.readonly',
    'https://www.googleapis.com/auth/contacts.readonly',
  ];

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
  ) {
    this.clientId = this.config.get('GOOGLE_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('GOOGLE_CLIENT_SECRET') ?? '';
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
      client_id: this.clientId,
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

  /**
   * Exchange authorization code for tokens
   * @param code Authorization code from Google
   * @param redirectUri Must match the redirect_uri used in the auth request
   */
  async exchangeCode(code: string, redirectUri: string): Promise<GoogleTokenResponse> {
    const response = await fetch('https://oauth2.googleapis.com/token', {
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
      this.logger.error(`Token exchange failed: ${error}`);
      throw new Error(`Token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<GoogleTokenResponse>;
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
  async saveTokens(userId: string, tokens: GoogleTokenResponse, email?: string): Promise<void> {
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
          accessToken: tokens.access_token,
          ...(tokens.refresh_token && { refreshToken: tokens.refresh_token }),
          expiresAt,
          scopes: tokens.scope,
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
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt,
        scopes: tokens.scope,
        email,
      });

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
      return record.accessToken;
    }

    // Refresh the token
    this.logger.debug(`Refreshing expired token for user ${userId}`);

    try {
      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          refresh_token: record.refreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        this.logger.error(`Token refresh failed for user ${userId}: ${error}`);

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
          accessToken: tokens.access_token,
          expiresAt,
        })
        .where(eq(googleOAuthTokens.userId, userId));

      this.logger.debug(`Refreshed token for user ${userId}`);
      return tokens.access_token;
    } catch (error) {
      this.logger.error(`Failed to refresh token for user ${userId}:`, error);
      return null;
    }
  }

  /**
   * Check if user has a valid connection
   */
  async isConnected(userId: string): Promise<{ connected: boolean; email?: string }> {
    const db = this.drizzle.db;

    const [record] = await db
      .select({
        email: googleOAuthTokens.email,
        expiresAt: googleOAuthTokens.expiresAt,
      })
      .from(googleOAuthTokens)
      .where(eq(googleOAuthTokens.userId, userId))
      .limit(1);

    if (!record) {
      return { connected: false };
    }

    return { connected: true, email: record.email ?? undefined };
  }

  /**
   * Disconnect (remove tokens) and clean up calendar data in meeting-service
   */
  async disconnect(userId: string): Promise<void> {
    const db = this.drizzle.db;

    await db.delete(googleOAuthTokens).where(eq(googleOAuthTokens.userId, userId));

    // Clean up calendar data in meeting-service
    await this.cleanupMeetingServiceData(userId);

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
        }),
      });

      if (!response.ok) {
        this.logger.warn(`Meeting-service calendar activation failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(
        `Failed to activate meeting-service calendar for user ${userId}:`,
        error,
      );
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
}
