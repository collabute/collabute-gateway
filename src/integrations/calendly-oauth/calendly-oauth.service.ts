import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import type { BookingProviderConnection } from '@/database/schema';
import {
  BookingConnectionsService,
  type BookingTokenRefreshOutcome,
} from '@/integrations/booking-providers/booking-connections.service';
import type {
  BookingAccessTokenResult,
  BookingProviderStatusDto,
  BookingWebhookRegistration,
  BookingWebhookStatus,
} from '@/integrations/booking-providers/booking-providers.types';
import { CalendarMeetingServiceClient } from '@/integrations/shared/calendar-meeting-service.client';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';

const PROVIDER = 'calendly' as const;
const AUTH_BASE_URL = 'https://auth.calendly.com';
const API_BASE_URL = 'https://api.calendly.com';
const WEBHOOK_EVENTS = ['invitee.created', 'invitee.canceled'] as const;
const REQUEST_TIMEOUT_MS = 15_000;

interface CalendlyTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  owner?: string;
  organization?: string;
}

interface CalendlyUser {
  uri: string;
  name?: string | null;
  email?: string | null;
  current_organization?: string | null;
}

interface CalendlyWebhookSubscription {
  uri: string;
  callback_url?: string;
}

@Injectable()
export class CalendlyOAuthService {
  private readonly logger = new Logger(CalendlyOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  // Write features (cancel, Scheduling API bookings, single-use links) ship
  // later; requesting the scopes now avoids a forced reconnect.
  private readonly scopes = [
    'users:read',
    'event_types:read',
    'scheduled_events:read',
    'scheduled_events:write',
    'scheduling_links:write',
    'webhooks:read',
    'webhooks:write',
  ] as const;

  constructor(
    private readonly config: ConfigService,
    private readonly connections: BookingConnectionsService,
    private readonly meetingService: CalendarMeetingServiceClient,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.clientId = this.config.get('CALENDLY_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('CALENDLY_CLIENT_SECRET') ?? '';
  }

  getConfigurationError(): string | null {
    const missing: string[] = [];
    if (!this.clientId) missing.push('CALENDLY_CLIENT_ID');
    if (!this.clientSecret) missing.push('CALENDLY_CLIENT_SECRET');
    if (!missing.length) return null;

    return `Calendly OAuth is not configured. Missing ${missing.join(', ')}.`;
  }

  isAllowedReturnUri(returnUri: string): boolean {
    return this.connections.isAllowedReturnUri(returnUri, PROVIDER);
  }

  async getAuthUrl(
    userId: string,
    organizationId?: string | null,
    returnUri = this.connections.defaultReturnUri(PROVIDER),
  ): Promise<{ url: string; state: string }> {
    const redirectUri = this.connections.callbackUrl(PROVIDER);
    const { codeVerifier, codeChallenge } = this.connections.createCodeVerifier();
    const state = await this.connections.createAuthState({
      provider: PROVIDER,
      userId,
      organizationId,
      redirectUri,
      returnUri,
      codeVerifier,
    });

    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: this.scopes.join(' '),
      state,
      code_challenge_method: 'S256',
      code_challenge: codeChallenge,
    });

    return { url: `${AUTH_BASE_URL}/oauth/authorize?${params.toString()}`, state };
  }

  async handleOAuthCallback(input: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<string> {
    const fallbackReturnUri = this.connections.defaultReturnUri(PROVIDER);
    if (!input.state) {
      return this.connections.completeRedirect(
        fallbackReturnUri,
        PROVIDER,
        'error',
        'missing_params',
      );
    }

    const stateRow = await this.connections.consumeState(PROVIDER, input.state);
    if (!stateRow) {
      return this.connections.completeRedirect(
        fallbackReturnUri,
        PROVIDER,
        'error',
        'expired_or_invalid_state',
      );
    }

    if (input.error) {
      return this.connections.completeRedirect(stateRow.returnUri, PROVIDER, 'error', input.error);
    }
    if (!input.code) {
      return this.connections.completeRedirect(
        stateRow.returnUri,
        PROVIDER,
        'error',
        'missing_params',
      );
    }

    try {
      const tokens = await this.exchangeCode(
        input.code,
        stateRow.redirectUri,
        stateRow.codeVerifier,
      );
      const user = await this.getCurrentUser(tokens.access_token);
      const previous = await this.connections.getConnection(stateRow.userId, PROVIDER);

      const connection = await this.connections.saveConnection({
        userId: stateRow.userId,
        organizationId: stateRow.organizationId,
        provider: PROVIDER,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        expiresInSeconds: tokens.expires_in ?? null,
        scopes: tokens.scope ?? this.scopes.join(' '),
        externalUserId: user.uri,
        externalOrganizationId: user.current_organization ?? tokens.organization ?? null,
        email: user.email ?? null,
        displayName: user.name ?? null,
      });

      if (previous?.webhookSubscriptionId) {
        await this.deleteWebhookSubscription(tokens.access_token, previous.webhookSubscriptionId);
      }
      const registration = await this.registerWebhook(connection, tokens.access_token);
      await this.connections.saveWebhookRegistration(connection.id, registration);

      if (!previous) this.integrationNotifications.notifyConnected(stateRow.userId, 'calendly');
      void this.meetingService.registerWatch(stateRow.userId, stateRow.organizationId, PROVIDER);

      return this.connections.completeRedirect(stateRow.returnUri, PROVIDER, 'success');
    } catch (error) {
      this.logger.error(
        `Calendly OAuth callback failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.connections.completeRedirect(
        stateRow.returnUri,
        PROVIDER,
        'error',
        'oauth_exchange_failed',
      );
    }
  }

  async getStatus(userId: string): Promise<BookingProviderStatusDto> {
    const available = this.getConfigurationError() === null;
    const connection = await this.connections.getConnection(userId, PROVIDER);
    if (!connection) return { connected: false, available };

    const webhookStatus = (connection.webhookStatus ?? null) as BookingWebhookStatus;
    const realtimeUpdates = webhookStatus === 'active';
    const paidPlan = this.isPaidPlan(connection.planTier);

    return {
      connected: true,
      available,
      email: connection.email ?? undefined,
      displayName: connection.displayName ?? undefined,
      needsReauth: connection.status === 'needs_reauth',
      webhookStatus,
      capabilities: {
        realtimeUpdates,
        // Webhooks and the Scheduling API are both gated on paid plans.
        scheduleMeetings: paidPlan ?? realtimeUpdates,
        cancelMeetings: true,
        rescheduleMeetings: false,
        schedulingLinks: true,
      },
    };
  }

  async getAccessToken(userId: string): Promise<BookingAccessTokenResult> {
    return this.connections.getValidAccessToken(PROVIDER, userId, (refreshToken) =>
      this.refreshTokens(refreshToken),
    );
  }

  async disconnect(userId: string): Promise<void> {
    const connection = await this.connections.getConnection(userId, PROVIDER);
    if (!connection) return;

    let accessToken: string | null = null;
    try {
      accessToken = (await this.getAccessToken(userId)).accessToken;
    } catch {
      accessToken = null;
    }

    if (accessToken && connection.webhookSubscriptionId) {
      await this.deleteWebhookSubscription(accessToken, connection.webhookSubscriptionId);
    }
    // Re-read: getAccessToken may have rotated the tokens.
    const latest = (await this.connections.getConnection(userId, PROVIDER)) ?? connection;
    await this.revokeTokens(latest);
    await this.connections.deleteConnection(connection.id);

    void this.meetingService.cleanup(userId, PROVIDER);
    this.integrationNotifications.notifyDisconnected(userId, 'calendly');
    this.logger.log(`Disconnected Calendly account for user ${userId}`);
  }

  private isPaidPlan(planTier: string | null): boolean | null {
    if (!planTier) return null;
    return !['basic', 'free'].includes(planTier.toLowerCase());
  }

  private basicAuthHeader(): string {
    return `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64')}`;
  }

  private async exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier: string | null,
  ): Promise<CalendlyTokenResponse> {
    const response = await fetch(`${AUTH_BASE_URL}/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: this.basicAuthHeader(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'CALENDLY_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        route: '/oauth/token',
      });
      throw new Error(`Calendly token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<CalendlyTokenResponse>;
  }

  private async refreshTokens(refreshToken: string): Promise<BookingTokenRefreshOutcome> {
    try {
      const response = await fetch(`${AUTH_BASE_URL}/oauth/token`, {
        method: 'POST',
        headers: {
          Authorization: this.basicAuthHeader(),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (body?.error === 'invalid_grant') return { kind: 'invalid_grant' };
        return { kind: 'failed', reason: `status ${response.status}` };
      }

      const tokens = (await response.json()) as CalendlyTokenResponse;
      return {
        kind: 'ok',
        tokens: {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token ?? null,
          expiresInSeconds: tokens.expires_in ?? null,
          scope: tokens.scope ?? null,
        },
      };
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private async getCurrentUser(accessToken: string): Promise<CalendlyUser> {
    const response = await fetch(`${API_BASE_URL}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Failed to get Calendly user: ${response.status}`);
    }

    const body = (await response.json()) as { resource?: CalendlyUser };
    if (!body.resource?.uri) {
      throw new Error('Calendly user response is missing the user URI');
    }
    return body.resource;
  }

  /**
   * Subscribes to the connected user's own invitee events (user scope, never
   * organization scope). Free plans can't create webhooks; meeting-service
   * polls those connections instead.
   */
  private async registerWebhook(
    connection: BookingProviderConnection,
    accessToken: string,
  ): Promise<BookingWebhookRegistration> {
    const baseUrl = this.connections.resolveWebhookBaseUrl();
    if (!baseUrl) {
      return { webhookStatus: null, webhookSubscriptionId: null, webhookSecret: null };
    }
    if (!connection.externalOrganizationId) {
      this.logger.warn(`Calendly connection ${connection.id} has no organization URI`);
      return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
    }

    const callbackUrl = this.connections.webhookUrl(baseUrl, PROVIDER, connection.id);
    const signingKey = this.connections.generateWebhookSecret();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(`${API_BASE_URL}/webhook_subscriptions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            url: callbackUrl,
            events: WEBHOOK_EVENTS,
            organization: connection.externalOrganizationId,
            user: connection.externalUserId,
            scope: 'user',
            signing_key: signingKey,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (response.ok) {
          const body = (await response.json()) as { resource?: CalendlyWebhookSubscription };
          return {
            webhookStatus: 'active',
            webhookSubscriptionId: body.resource?.uri ?? null,
            webhookSecret: signingKey,
          };
        }

        if (response.status === 403) {
          return {
            webhookStatus: 'unavailable_plan',
            webhookSubscriptionId: null,
            webhookSecret: null,
          };
        }

        if (response.status === 409 && attempt === 0) {
          const removed = await this.removeExistingSubscription(
            accessToken,
            connection,
            callbackUrl,
          );
          if (removed) continue;
        }

        this.logger.warn(`Calendly webhook subscription failed: ${response.status}`);
        return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
      } catch (error) {
        this.logger.warn(
          `Calendly webhook subscription failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
      }
    }

    return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
  }

  private async removeExistingSubscription(
    accessToken: string,
    connection: BookingProviderConnection,
    callbackUrl: string,
  ): Promise<boolean> {
    const params = new URLSearchParams({
      organization: connection.externalOrganizationId ?? '',
      user: connection.externalUserId,
      scope: 'user',
      count: '100',
    });
    const response = await fetch(`${API_BASE_URL}/webhook_subscriptions?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return false;

    const body = (await response.json()) as { collection?: CalendlyWebhookSubscription[] };
    const existing = body.collection?.find((item) => item.callback_url === callbackUrl);
    if (!existing) return false;

    return this.deleteWebhookSubscription(accessToken, existing.uri);
  }

  private async deleteWebhookSubscription(
    accessToken: string,
    subscriptionUri: string,
  ): Promise<boolean> {
    if (!subscriptionUri.startsWith(`${API_BASE_URL}/webhook_subscriptions/`)) return false;
    try {
      const response = await fetch(subscriptionUri, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok && response.status !== 404) {
        this.logger.warn(`Calendly webhook deletion failed: ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.warn(
        `Calendly webhook deletion failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private async revokeTokens(connection: BookingProviderConnection): Promise<void> {
    let tokens: string[];
    try {
      tokens = [
        this.connections.decryptRefreshToken(connection),
        this.connections.decryptAccessToken(connection),
      ].filter((token): token is string => Boolean(token));
    } catch {
      return;
    }

    for (const token of tokens) {
      try {
        const response = await fetch(`${AUTH_BASE_URL}/oauth/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: this.clientId,
            client_secret: this.clientSecret,
            token,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          this.logger.warn(`Calendly token revocation failed: ${response.status}`);
        }
      } catch (error) {
        this.logger.warn(
          `Calendly token revocation failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
