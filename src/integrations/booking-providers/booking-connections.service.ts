import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  bookingOAuthStates,
  bookingProviderConnections,
  type BookingProvider,
  type BookingProviderConnection,
} from '@/database/schema';
import { generateOAuthState, hashOAuthSecret } from '@/integrations/shared/oauth-state.util';
import type {
  BookingAccessTokenResult,
  BookingConnectionInput,
  BookingWebhookRegistration,
  ConsumedBookingOAuthState,
} from './booking-providers.types';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_WINDOW_MS = 2 * 60 * 1000;

export interface RefreshedBookingTokens {
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
  scope?: string | null;
}

export type BookingTokenRefreshOutcome =
  | { kind: 'ok'; tokens: RefreshedBookingTokens }
  | { kind: 'invalid_grant' }
  | { kind: 'failed'; reason: string };

/**
 * Shared persistence and OAuth plumbing for booking providers (Calendly,
 * Cal.com): pending OAuth state, connection rows with encrypted secrets, token
 * refresh, and the desktop completion redirect.
 */
@Injectable()
export class BookingConnectionsService {
  private readonly logger = new Logger(BookingConnectionsService.name);
  private readonly appUrl: string;
  private readonly refreshesInFlight = new Map<string, Promise<BookingAccessTokenResult>>();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
  }

  defaultReturnUri(provider: BookingProvider): string {
    return `collabute://integrations/${provider}/complete`;
  }

  isAllowedReturnUri(returnUri: string, provider: BookingProvider): boolean {
    try {
      const parsed = new URL(returnUri);
      const isCollabuteScheme =
        parsed.protocol === 'collabute:' || /^collabute-[a-z0-9-]+:$/.test(parsed.protocol);
      return (
        isCollabuteScheme &&
        parsed.host === 'integrations' &&
        parsed.pathname === `/${provider}/complete`
      );
    } catch {
      return false;
    }
  }

  callbackUrl(provider: BookingProvider): string {
    return `${this.appUrl.replace(/\/+$/, '')}/api/${provider}-oauth/oauth/callback`;
  }

  createCodeVerifier(): { codeVerifier: string; codeChallenge: string } {
    const codeVerifier = randomBytes(48).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    return { codeVerifier, codeChallenge };
  }

  async createAuthState(input: {
    provider: BookingProvider;
    userId: string;
    organizationId?: string | null;
    redirectUri: string;
    returnUri: string;
    codeVerifier?: string | null;
  }): Promise<string> {
    const state = generateOAuthState();

    await this.drizzle.db.insert(bookingOAuthStates).values({
      provider: input.provider,
      stateHash: hashOAuthSecret(state),
      userId: input.userId,
      organizationId: input.organizationId ?? null,
      codeVerifierEncrypted: input.codeVerifier
        ? this.tokenEncryption.encrypt(input.codeVerifier)
        : null,
      redirectUri: input.redirectUri,
      returnTo: 'desktop',
      returnUri: input.returnUri,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });

    return state;
  }

  async consumeState(
    provider: BookingProvider,
    state: string,
  ): Promise<ConsumedBookingOAuthState | null> {
    const [stateRow] = await this.drizzle.db
      .select()
      .from(bookingOAuthStates)
      .where(
        and(
          eq(bookingOAuthStates.provider, provider),
          eq(bookingOAuthStates.stateHash, hashOAuthSecret(state)),
          isNull(bookingOAuthStates.consumedAt),
          gt(bookingOAuthStates.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!stateRow) return null;

    await this.drizzle.db
      .update(bookingOAuthStates)
      .set({ consumedAt: new Date() })
      .where(eq(bookingOAuthStates.id, stateRow.id));

    return {
      userId: stateRow.userId,
      organizationId: stateRow.organizationId,
      redirectUri: stateRow.redirectUri,
      returnUri: stateRow.returnUri,
      codeVerifier: stateRow.codeVerifierEncrypted
        ? this.tokenEncryption.decrypt(stateRow.codeVerifierEncrypted)
        : null,
    };
  }

  completeRedirect(
    returnUri: string,
    provider: BookingProvider,
    status: 'success' | 'error',
    error?: string,
  ): string {
    const separator = returnUri.includes('?') ? '&' : '?';
    const params = new URLSearchParams({ provider, status });
    if (error) params.set('error', error);
    return `${returnUri}${separator}${params.toString()}`;
  }

  /**
   * Public https base the providers can deliver webhooks to. Null in local
   * development, where no public https address is configured.
   */
  resolveWebhookBaseUrl(): string | null {
    const candidates = [
      this.config.get('CALENDAR_WEBHOOK_BASE_URL'),
      this.config.get('APP_URL'),
      this.config.get('API_URL'),
    ];
    const baseUrl = candidates.find((candidate) => {
      if (!candidate) return false;
      try {
        const url = new URL(candidate);
        return url.protocol === 'https:' && !url.hostname.endsWith('.railway.internal');
      } catch {
        return false;
      }
    });

    return baseUrl ? baseUrl.replace(/\/+$/, '') : null;
  }

  webhookUrl(baseUrl: string, provider: BookingProvider, connectionId: string): string {
    return `${baseUrl}/api/booking-webhooks/${provider}?connection=${encodeURIComponent(connectionId)}`;
  }

  generateWebhookSecret(): string {
    return randomBytes(32).toString('hex');
  }

  async getConnection(
    userId: string,
    provider: BookingProvider,
  ): Promise<BookingProviderConnection | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(bookingProviderConnections)
      .where(
        and(
          eq(bookingProviderConnections.userId, userId),
          eq(bookingProviderConnections.provider, provider),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async getConnectionById(
    connectionId: string,
    provider: BookingProvider,
  ): Promise<BookingProviderConnection | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(bookingProviderConnections)
      .where(
        and(
          eq(bookingProviderConnections.id, connectionId),
          eq(bookingProviderConnections.provider, provider),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  /** Upserts the user's single connection for this provider. */
  async saveConnection(input: BookingConnectionInput): Promise<BookingProviderConnection> {
    const accessTokenEncrypted = this.tokenEncryption.encrypt(input.accessToken);
    const refreshTokenEncrypted = input.refreshToken
      ? this.tokenEncryption.encrypt(input.refreshToken)
      : null;
    const expiresAt =
      typeof input.expiresInSeconds === 'number'
        ? new Date(Date.now() + input.expiresInSeconds * 1000)
        : null;

    const values = {
      organizationId: input.organizationId,
      accessTokenEncrypted,
      ...(refreshTokenEncrypted ? { refreshTokenEncrypted } : {}),
      expiresAt,
      scopes: input.scopes,
      externalUserId: input.externalUserId,
      externalOrganizationId: input.externalOrganizationId,
      email: input.email,
      displayName: input.displayName,
      ...(input.planTier !== undefined ? { planTier: input.planTier } : {}),
      status: 'active' as const,
      lastError: null,
    };

    const [row] = await this.drizzle.db
      .insert(bookingProviderConnections)
      .values({
        userId: input.userId,
        provider: input.provider,
        ...values,
        refreshTokenEncrypted,
      })
      .onConflictDoUpdate({
        target: [bookingProviderConnections.userId, bookingProviderConnections.provider],
        set: values,
      })
      .returning();

    return row;
  }

  async saveWebhookRegistration(
    connectionId: string,
    registration: BookingWebhookRegistration,
  ): Promise<void> {
    await this.drizzle.db
      .update(bookingProviderConnections)
      .set({
        webhookStatus: registration.webhookStatus,
        webhookSubscriptionId: registration.webhookSubscriptionId,
        webhookSecretEncrypted: registration.webhookSecret
          ? this.tokenEncryption.encrypt(registration.webhookSecret)
          : null,
      })
      .where(eq(bookingProviderConnections.id, connectionId));
  }

  decryptWebhookSecret(connection: BookingProviderConnection): string | null {
    if (!connection.webhookSecretEncrypted) return null;
    try {
      return this.tokenEncryption.decrypt(connection.webhookSecretEncrypted);
    } catch {
      this.logger.warn(`Stored webhook secret for connection ${connection.id} is unreadable`);
      return null;
    }
  }

  decryptAccessToken(connection: BookingProviderConnection): string {
    return this.tokenEncryption.decrypt(connection.accessTokenEncrypted);
  }

  decryptRefreshToken(connection: BookingProviderConnection): string | null {
    return connection.refreshTokenEncrypted
      ? this.tokenEncryption.decrypt(connection.refreshTokenEncrypted)
      : null;
  }

  async deleteConnection(connectionId: string): Promise<void> {
    await this.drizzle.db
      .delete(bookingProviderConnections)
      .where(eq(bookingProviderConnections.id, connectionId));
  }

  async markNeedsReauth(connectionId: string, lastError: string): Promise<void> {
    await this.drizzle.db
      .update(bookingProviderConnections)
      .set({ status: 'needs_reauth', lastError })
      .where(eq(bookingProviderConnections.id, connectionId));
  }

  /**
   * Returns a usable access token, refreshing it when it expires within two
   * minutes. A rejected refresh grant flips the connection to needs_reauth.
   * Refreshes for the same connection are coalesced because providers rotate
   * refresh tokens on use.
   */
  async getValidAccessToken(
    provider: BookingProvider,
    userId: string,
    refresh: (refreshToken: string) => Promise<BookingTokenRefreshOutcome>,
  ): Promise<BookingAccessTokenResult> {
    const connection = await this.getConnection(userId, provider);
    if (!connection) return { accessToken: null, error: 'not_connected' };
    if (connection.status === 'needs_reauth') return { accessToken: null, error: 'needs_reauth' };

    if (!this.isExpiring(connection.expiresAt)) {
      return { accessToken: this.decryptAccessToken(connection) };
    }

    const inFlight = this.refreshesInFlight.get(connection.id);
    if (inFlight) return inFlight;

    const pending = this.refreshConnection(provider, connection, refresh).finally(() => {
      this.refreshesInFlight.delete(connection.id);
    });
    this.refreshesInFlight.set(connection.id, pending);
    return pending;
  }

  private async refreshConnection(
    provider: BookingProvider,
    connection: BookingProviderConnection,
    refresh: (refreshToken: string) => Promise<BookingTokenRefreshOutcome>,
  ): Promise<BookingAccessTokenResult> {
    const refreshToken = this.decryptRefreshToken(connection);
    if (!refreshToken) {
      await this.markNeedsReauth(connection.id, 'missing_refresh_token');
      return { accessToken: null, error: 'needs_reauth' };
    }

    const outcome = await refresh(refreshToken);

    if (outcome.kind === 'ok') {
      const { tokens } = outcome;
      await this.drizzle.db
        .update(bookingProviderConnections)
        .set({
          accessTokenEncrypted: this.tokenEncryption.encrypt(tokens.accessToken),
          ...(tokens.refreshToken
            ? { refreshTokenEncrypted: this.tokenEncryption.encrypt(tokens.refreshToken) }
            : {}),
          expiresAt:
            typeof tokens.expiresInSeconds === 'number'
              ? new Date(Date.now() + tokens.expiresInSeconds * 1000)
              : null,
          ...(tokens.scope ? { scopes: tokens.scope } : {}),
        })
        .where(eq(bookingProviderConnections.id, connection.id));
      return { accessToken: tokens.accessToken };
    }

    if (outcome.kind === 'invalid_grant') {
      // Another gateway instance may have rotated the refresh token first.
      const latest = await this.getConnectionById(connection.id, provider);
      if (
        latest &&
        latest.refreshTokenEncrypted !== connection.refreshTokenEncrypted &&
        !this.isExpiring(latest.expiresAt)
      ) {
        return { accessToken: this.decryptAccessToken(latest) };
      }

      this.logger.warn(`${provider} refresh grant rejected for connection ${connection.id}`);
      await this.markNeedsReauth(connection.id, 'invalid_grant');
      return { accessToken: null, error: 'needs_reauth' };
    }

    this.logger.warn(
      `${provider} token refresh failed for connection ${connection.id}: ${outcome.reason}`,
    );
    if (connection.expiresAt && connection.expiresAt.getTime() > Date.now()) {
      return { accessToken: this.decryptAccessToken(connection) };
    }
    throw new ServiceUnavailableException(`${provider} token refresh is temporarily unavailable`);
  }

  private isExpiring(expiresAt: Date | null): boolean {
    if (!expiresAt) return false;
    return expiresAt.getTime() < Date.now() + REFRESH_WINDOW_MS;
  }
}
