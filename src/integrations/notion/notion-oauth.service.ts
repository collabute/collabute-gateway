import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { notionConnections, notionOAuthStates } from '@/database/schema';
import { IntegrationNotificationService } from '@/integrations/shared/integration-notification.service';
import { safeOAuthErrorCode } from '@/integrations/shared/mobile-oauth-return.util';
import {
  generateBoundOAuthState,
  hashOAuthSecret,
  returnTargetFromValidatedOAuthState,
  type OAuthReturnTarget,
} from '@/integrations/shared/oauth-state.util';
import type { NotionOAuthCallbackResult, NotionStatus } from './notion.types';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const NOTION_AUTHORIZE_URL = 'https://api.notion.com/v1/oauth/authorize';
const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';

interface NotionTokenResponse {
  access_token: string;
  bot_id?: string;
  workspace_id?: string;
  workspace_name?: string | null;
  workspace_icon?: string | null;
}

@Injectable()
export class NotionOauthService {
  private readonly logger = new Logger(NotionOauthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly appUrl: string;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly integrationNotifications: IntegrationNotificationService,
  ) {
    this.clientId = this.config.get('NOTION_CLIENT_ID') ?? '';
    this.clientSecret = this.config.get('NOTION_CLIENT_SECRET') ?? '';
    this.appUrl = this.config.get('APP_URL') ?? 'http://localhost:8080';
  }

  getConfigurationError(): string | null {
    const missing: string[] = [];
    if (!this.clientId) missing.push('NOTION_CLIENT_ID');
    if (!this.clientSecret) missing.push('NOTION_CLIENT_SECRET');
    if (!missing.length) return null;

    return `Notion OAuth is not configured. Missing ${missing.join(', ')}.`;
  }

  getWebCallbackUrl(status: 'success' | 'error', error?: string): string {
    const base = this.trimTrailingSlash(
      this.config.get('FRONTEND_URL') ?? this.config.get('LANDING_URL') ?? 'http://localhost:3000',
    );
    const params = new URLSearchParams({ provider: 'notion', status });
    if (status === 'error') params.set('error', safeOAuthErrorCode(error));
    return `${base}/app/integrations?${params.toString()}`;
  }

  async createAuthorizationUrl(
    userId: string,
    organizationId?: string | null,
    options: { returnTo?: OAuthReturnTarget } = {},
  ): Promise<{ url: string; state: string }> {
    const redirectUri = this.redirectUri;
    const state = generateBoundOAuthState(options.returnTo);

    await this.drizzle.db.insert(notionOAuthStates).values({
      stateHash: hashOAuthSecret(state),
      userId,
      organizationId: organizationId ?? null,
      redirectUri,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      owner: 'user',
      state,
    });

    return { url: `${NOTION_AUTHORIZE_URL}?${params.toString()}`, state };
  }

  /**
   * Handles the OAuth callback. Returns a result the controller renders as a
   * small HTML page (the desktop app polls status rather than deep-linking).
   */
  async handleCallback(input: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<NotionOAuthCallbackResult> {
    if (!input.state) {
      return { status: 'error', error: 'missing_params' };
    }

    const [stateRow] = await this.drizzle.db
      .select()
      .from(notionOAuthStates)
      .where(
        and(
          eq(notionOAuthStates.stateHash, hashOAuthSecret(input.state)),
          isNull(notionOAuthStates.consumedAt),
          gt(notionOAuthStates.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!stateRow) {
      return { status: 'error', error: 'expired_or_invalid_state' };
    }

    // The complete state value has matched the stored hash, so its fixed
    // return marker can now be trusted. Never parse the marker before lookup.
    const returnTo = returnTargetFromValidatedOAuthState(input.state);

    await this.drizzle.db
      .update(notionOAuthStates)
      .set({ consumedAt: new Date() })
      .where(eq(notionOAuthStates.id, stateRow.id));

    if (input.error) {
      return this.callbackResult('error', returnTo, input.error);
    }

    if (!input.code) {
      return this.callbackResult('error', returnTo, 'missing_params');
    }

    try {
      const tokens = await this.exchangeCode(input.code, stateRow.redirectUri);
      await this.saveConnection(stateRow.userId, tokens);
      return this.callbackResult('success', returnTo);
    } catch (error) {
      this.logger.error(`Notion OAuth callback failed: ${String(error)}`);
      return this.callbackResult('error', returnTo, 'oauth_exchange_failed');
    }
  }

  async getStatus(userId: string): Promise<NotionStatus> {
    const [record] = await this.drizzle.db
      .select({
        workspaceName: notionConnections.workspaceName,
        workspaceIcon: notionConnections.workspaceIcon,
      })
      .from(notionConnections)
      .where(eq(notionConnections.userId, userId))
      .limit(1);

    if (!record) return { connected: false };

    return {
      connected: true,
      workspaceName: record.workspaceName ?? undefined,
      workspaceIcon: record.workspaceIcon ?? undefined,
    };
  }

  /** Notion has no token revocation endpoint; deleting the row is disconnect. */
  async disconnect(userId: string): Promise<void> {
    await this.drizzle.db.delete(notionConnections).where(eq(notionConnections.userId, userId));
    this.integrationNotifications.notifyDisconnected(userId, 'notion');
    this.logger.log(`Disconnected Notion for user ${userId}`);
  }

  async getDecryptedToken(userId: string): Promise<string | null> {
    const [record] = await this.drizzle.db
      .select({ accessToken: notionConnections.accessToken })
      .from(notionConnections)
      .where(eq(notionConnections.userId, userId))
      .limit(1);

    if (!record) return null;

    try {
      return this.tokenEncryption.decrypt(record.accessToken);
    } catch (error) {
      this.logger.error(`Failed to decrypt Notion token for user ${userId}: ${String(error)}`);
      return null;
    }
  }

  /** Called when Notion rejects the stored token (user revoked in Notion UI). */
  async handleRevokedToken(userId: string): Promise<void> {
    this.logger.warn(`Notion rejected the stored token for user ${userId}; removing connection`);
    await this.disconnect(userId);
  }

  private async exchangeCode(code: string, redirectUri: string): Promise<NotionTokenResponse> {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const response = await fetch(NOTION_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'NOTION_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        requestId: response.headers.get('x-request-id') ?? null,
        route: '/v1/oauth/token',
      });
      throw new Error(`Notion token exchange failed: ${response.status}`);
    }

    return response.json() as Promise<NotionTokenResponse>;
  }

  private async saveConnection(userId: string, tokens: NotionTokenResponse): Promise<void> {
    const [existing] = await this.drizzle.db
      .select({ userId: notionConnections.userId })
      .from(notionConnections)
      .where(eq(notionConnections.userId, userId))
      .limit(1);

    const encryptedToken = this.tokenEncryption.encrypt(tokens.access_token);
    const values = {
      accessToken: encryptedToken,
      botId: tokens.bot_id ?? null,
      workspaceId: tokens.workspace_id ?? null,
      workspaceName: tokens.workspace_name ?? null,
      workspaceIcon: tokens.workspace_icon ?? null,
    };

    await this.drizzle.db
      .insert(notionConnections)
      .values({ userId, ...values })
      .onConflictDoUpdate({
        target: notionConnections.userId,
        set: values,
      });

    if (!existing) {
      this.integrationNotifications.notifyConnected(userId, 'notion');
    }
  }

  private get redirectUri(): string {
    return (
      this.config.get('NOTION_OAUTH_REDIRECT_URI') ??
      `${this.trimTrailingSlash(this.appUrl)}/api/notion/oauth/callback`
    );
  }

  private trimTrailingSlash(value: string): string {
    return value.replace(/\/+$/, '');
  }

  private callbackResult(
    status: 'success' | 'error',
    returnTo: OAuthReturnTarget | undefined,
    error?: string,
  ): NotionOAuthCallbackResult {
    return {
      status,
      ...(error ? { error } : {}),
      ...(returnTo ? { returnTo } : {}),
    };
  }
}
