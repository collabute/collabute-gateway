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

const PROVIDER = 'calcom' as const;
const AUTHORIZE_URL = 'https://app.cal.com/auth/oauth2/authorize';
const API_BASE_URL = 'https://api.cal.com/v2';
const TOKEN_URL = `${API_BASE_URL}/auth/oauth2/token`;
const REQUEST_TIMEOUT_MS = 15_000;
// BOOKING_CONFIRMED is not an accepted trigger on POST /v2/webhooks; confirmed
// bookings arrive as BOOKING_CREATED.
const WEBHOOK_TRIGGERS = [
  'BOOKING_CREATED',
  'BOOKING_RESCHEDULED',
  'BOOKING_CANCELLED',
  'BOOKING_REJECTED',
  'BOOKING_REQUESTED',
] as const;

interface CalcomTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

interface CalcomMe {
  id: number;
  email?: string | null;
  name?: string | null;
  username?: string | null;
  organizationId?: number | null;
}

@Injectable()
export class CalcomOAuthService {
  private readonly logger = new Logger(CalcomOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly scopes = [
    'BOOKING_READ',
    'BOOKING_WRITE',
    'EVENT_TYPE_READ',
    'EVENT_TYPE_WRITE',
    'WEBHOOK_READ',
    'WEBHOOK_WRITE',
    'APPS_READ',
    'PROFILE_READ',
  ] as const;

  constructor(
    private readonly config: ConfigService,
    private readonly connections: BookingConnectionsService,
    private readonly meetingService: CalendarMeetingServiceClient,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.clientId = this.config.get('CALCOM_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('CALCOM_CLIENT_SECRET') ?? '';
  }

  getConfigurationError(): string | null {
    if (!this.config.get('CALCOM_ENABLED')) return 'Cal.com is not available yet.';
    const missing: string[] = [];
    if (!this.clientId) missing.push('CALCOM_CLIENT_ID');
    if (!this.clientSecret) missing.push('CALCOM_CLIENT_SECRET');
    if (!missing.length) return null;

    return `Cal.com OAuth is not configured. Missing ${missing.join(', ')}.`;
  }

  isAllowedReturnUri(returnUri: string): boolean {
    return this.connections.isAllowedReturnUri(returnUri, PROVIDER);
  }

  /**
   * Cal.com documents PKCE for public clients only; this is a confidential
   * client, so the exchange authenticates with the client secret instead.
   */
  async getAuthUrl(
    userId: string,
    organizationId?: string | null,
    returnUri = this.connections.defaultReturnUri(PROVIDER),
  ): Promise<{ url: string; state: string }> {
    const redirectUri = this.connections.callbackUrl(PROVIDER);
    const state = await this.connections.createAuthState({
      provider: PROVIDER,
      userId,
      organizationId,
      redirectUri,
      returnUri,
    });

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      state,
      scope: this.scopes.join(' '),
    });

    return { url: `${AUTHORIZE_URL}?${params.toString()}`, state };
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
      const tokens = await this.exchangeCode(input.code, stateRow.redirectUri);
      const me = await this.getMe(tokens.access_token);
      const previous = await this.connections.getConnection(stateRow.userId, PROVIDER);

      const connection = await this.connections.saveConnection({
        userId: stateRow.userId,
        organizationId: stateRow.organizationId,
        provider: PROVIDER,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        expiresInSeconds: tokens.expires_in ?? null,
        scopes: tokens.scope ?? this.scopes.join(' '),
        externalUserId: String(me.id),
        externalOrganizationId:
          me.organizationId === null || me.organizationId === undefined
            ? null
            : String(me.organizationId),
        email: me.email ?? null,
        displayName: me.name ?? me.username ?? null,
      });

      if (previous?.webhookSubscriptionId) {
        await this.deleteWebhook(tokens.access_token, previous.webhookSubscriptionId);
      }
      const registration = await this.registerWebhook(connection, tokens.access_token);
      await this.connections.saveWebhookRegistration(connection.id, registration);

      if (!previous) this.integrationNotifications.notifyConnected(stateRow.userId, 'calcom');
      void this.meetingService.registerWatch(stateRow.userId, stateRow.organizationId, PROVIDER);

      return this.connections.completeRedirect(stateRow.returnUri, PROVIDER, 'success');
    } catch (error) {
      this.logger.error(
        `Cal.com OAuth callback failed: ${error instanceof Error ? error.message : String(error)}`,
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
    return {
      connected: true,
      available,
      email: connection.email ?? undefined,
      displayName: connection.displayName ?? undefined,
      needsReauth: connection.status === 'needs_reauth',
      webhookStatus,
      capabilities: {
        realtimeUpdates: webhookStatus === 'active',
        scheduleMeetings: true,
        cancelMeetings: true,
        rescheduleMeetings: true,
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

    if (connection.webhookSubscriptionId) {
      try {
        const { accessToken } = await this.getAccessToken(userId);
        if (accessToken) await this.deleteWebhook(accessToken, connection.webhookSubscriptionId);
      } catch {
        // Best effort: the row is removed regardless.
      }
    }
    // Cal.com does not document a token revocation endpoint.
    await this.connections.deleteConnection(connection.id);

    void this.meetingService.cleanup(userId, PROVIDER);
    this.integrationNotifications.notifyDisconnected(userId, 'calcom');
    this.logger.log(`Disconnected Cal.com account for user ${userId}`);
  }

  private async exchangeCode(code: string, redirectUri: string): Promise<CalcomTokenResponse> {
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'CALCOM_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        route: '/v2/auth/oauth2/token',
      });
      throw new Error(`Cal.com token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<CalcomTokenResponse>;
  }

  private async refreshTokens(refreshToken: string): Promise<BookingTokenRefreshOutcome> {
    try {
      const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (body?.error === 'invalid_grant') return { kind: 'invalid_grant' };
        return { kind: 'failed', reason: `status ${response.status}` };
      }

      const tokens = (await response.json()) as CalcomTokenResponse;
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

  private async getMe(accessToken: string): Promise<CalcomMe> {
    const response = await fetch(`${API_BASE_URL}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Failed to get Cal.com profile: ${response.status}`);
    }

    const body = (await response.json()) as { data?: CalcomMe };
    if (typeof body.data?.id !== 'number') {
      throw new Error('Cal.com profile response is missing the user id');
    }
    return body.data;
  }

  private async registerWebhook(
    connection: BookingProviderConnection,
    accessToken: string,
  ): Promise<BookingWebhookRegistration> {
    const baseUrl = this.connections.resolveWebhookBaseUrl();
    if (!baseUrl) {
      return { webhookStatus: null, webhookSubscriptionId: null, webhookSecret: null };
    }

    const secret = this.connections.generateWebhookSecret();
    try {
      const response = await fetch(`${API_BASE_URL}/webhooks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          active: true,
          subscriberUrl: this.connections.webhookUrl(baseUrl, PROVIDER, connection.id),
          triggers: WEBHOOK_TRIGGERS,
          secret,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(`Cal.com webhook creation failed: ${response.status}`);
        return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
      }

      const body = (await response.json()) as { data?: { id?: number | string } };
      const webhookId = body.data?.id;
      return {
        webhookStatus: 'active',
        webhookSubscriptionId: webhookId === undefined ? null : String(webhookId),
        webhookSecret: secret,
      };
    } catch (error) {
      this.logger.warn(
        `Cal.com webhook creation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { webhookStatus: 'error', webhookSubscriptionId: null, webhookSecret: null };
    }
  }

  private async deleteWebhook(accessToken: string, webhookId: string): Promise<void> {
    try {
      const response = await fetch(`${API_BASE_URL}/webhooks/${encodeURIComponent(webhookId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok && response.status !== 404) {
        this.logger.warn(`Cal.com webhook deletion failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.warn(
        `Cal.com webhook deletion failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
