import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { googleIdentities } from '@/database/schema/google';
import { GoogleTokenService } from './google-token.service';
import type { GoogleCalendarConnectionStatus, TokenSource } from './google.types';
import { REQUIRED_CALENDAR_SCOPES } from './google.types';

@Injectable()
export class GoogleCalendarService {
  private readonly logger = new Logger(GoogleCalendarService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenService: GoogleTokenService,
  ) {}

  /**
   * Gets the calendar connection status for a user
   */
  async getConnectionStatus(userId: string): Promise<GoogleCalendarConnectionStatus> {
    const identity = await this.drizzle.db
      .select()
      .from(googleIdentities)
      .where(eq(googleIdentities.userId, userId))
      .limit(1);

    if (!identity.length || !identity[0].isConnected) {
      return {
        connected: false,
        email: null,
        scopes: [],
        lastSyncedAt: null,
        error: null,
        tokenSource: null,
      };
    }

    const record = identity[0];
    const hasCalendarScope = this.hasRequiredScopes(record.grantedScopes ?? []);

    return {
      connected: record.isConnected && hasCalendarScope,
      email: record.googleEmail,
      scopes: record.grantedScopes ?? [],
      lastSyncedAt: record.lastRefreshedAt?.toISOString() ?? null,
      error: record.tokenError,
      tokenSource: record.tokenSource,
    };
  }

  /**
   * Stores Google OAuth tokens after successful authorization
   * @param tokenSource - 'workos' if from Google SSO login, 'direct' if from separate OAuth flow
   */
  async storeConnection(
    userId: string,
    googleEmail: string,
    googleUserId: string,
    refreshToken: string,
    scopes: string[],
    accessTokenExpiresAt: Date,
    tokenSource: TokenSource = 'direct',
  ): Promise<void> {
    const encryptedRefreshToken = this.tokenService.encrypt(refreshToken);

    // Upsert: update if exists, insert if not
    const existing = await this.drizzle.db
      .select({ id: googleIdentities.id })
      .from(googleIdentities)
      .where(eq(googleIdentities.userId, userId))
      .limit(1);

    if (existing.length) {
      await this.drizzle.db
        .update(googleIdentities)
        .set({
          googleEmail,
          googleUserId,
          refreshToken: encryptedRefreshToken,
          grantedScopes: scopes,
          accessTokenExpiresAt,
          isConnected: true,
          tokenError: null,
          lastRefreshedAt: new Date(),
          tokenSource,
        })
        .where(eq(googleIdentities.userId, userId));
    } else {
      await this.drizzle.db.insert(googleIdentities).values({
        userId,
        googleEmail,
        googleUserId,
        refreshToken: encryptedRefreshToken,
        grantedScopes: scopes,
        accessTokenExpiresAt,
        isConnected: true,
        lastRefreshedAt: new Date(),
        tokenSource,
      });
    }

    this.logger.log(
      `Stored Google Calendar connection for user ${userId} (source: ${tokenSource})`,
    );
  }

  /**
   * Disconnects a user's Google Calendar integration
   */
  async disconnect(userId: string): Promise<boolean> {
    const identity = await this.drizzle.db
      .select()
      .from(googleIdentities)
      .where(eq(googleIdentities.userId, userId))
      .limit(1);

    if (!identity.length) {
      return false;
    }

    const record = identity[0];

    // Try to revoke the token with Google
    if (record.refreshToken) {
      try {
        const decryptedToken = this.tokenService.decrypt(record.refreshToken);
        await this.tokenService.revokeToken(decryptedToken);
      } catch (error) {
        this.logger.warn(`Failed to revoke Google token for user ${userId}:`, error);
      }
    }

    // Update the record to mark as disconnected
    await this.drizzle.db
      .update(googleIdentities)
      .set({
        isConnected: false,
        refreshToken: null,
        grantedScopes: [],
        tokenError: null,
      })
      .where(eq(googleIdentities.userId, userId));

    this.logger.log(`Disconnected Google Calendar for user ${userId}`);
    return true;
  }

  /**
   * Gets a valid access token for a user (refreshing if needed)
   * Used by other services via internal API
   */
  async getAccessToken(userId: string): Promise<{ accessToken: string; expiresAt: Date } | null> {
    const identity = await this.drizzle.db
      .select()
      .from(googleIdentities)
      .where(eq(googleIdentities.userId, userId))
      .limit(1);

    if (!identity.length || !identity[0].isConnected || !identity[0].refreshToken) {
      return null;
    }

    const record = identity[0];

    // Check if we need to refresh (token expires in less than 5 minutes)
    const now = new Date();
    const expiresAt = record.accessTokenExpiresAt;
    const needsRefresh = !expiresAt || expiresAt.getTime() - now.getTime() < 5 * 60 * 1000;

    if (!needsRefresh && expiresAt) {
      // We don't store access tokens, so we always need to refresh
      // This is a simplification - in production you might cache the access token
    }

    try {
      // We already checked refreshToken is not null above
      const decryptedRefreshToken = this.tokenService.decrypt(record.refreshToken as string);
      const {
        accessToken,
        expiresAt: newExpiresAt,
        newRefreshToken,
      } = await this.tokenService.refreshAccessToken(decryptedRefreshToken);

      // Update the stored tokens if we got a new refresh token
      const updateData: Partial<typeof record> = {
        accessTokenExpiresAt: newExpiresAt,
        lastRefreshedAt: new Date(),
        tokenError: null,
      };

      if (newRefreshToken) {
        updateData.refreshToken = this.tokenService.encrypt(newRefreshToken);
      }

      await this.drizzle.db
        .update(googleIdentities)
        .set(updateData)
        .where(eq(googleIdentities.userId, userId));

      return { accessToken, expiresAt: newExpiresAt };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to get access token for user ${userId}: ${errorMessage}`);

      // Store the error for debugging
      await this.drizzle.db
        .update(googleIdentities)
        .set({ tokenError: errorMessage })
        .where(eq(googleIdentities.userId, userId));

      return null;
    }
  }

  /**
   * Checks if the granted scopes include all required calendar scopes
   */
  private hasRequiredScopes(grantedScopes: string[]): boolean {
    return REQUIRED_CALENDAR_SCOPES.every((scope) => grantedScopes.includes(scope));
  }
}
