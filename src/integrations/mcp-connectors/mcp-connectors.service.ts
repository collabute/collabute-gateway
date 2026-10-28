import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  remoteMcpClientRegistrations,
  userMcpConnections,
  userMcpOAuthStates,
  type UserMcpConnection,
} from '@/database/schema';
import {
  mobileOAuthCompletionUri,
  safeOAuthErrorCode,
} from '@/integrations/shared/mobile-oauth-return.util';
import {
  generateBoundOAuthState,
  hashOAuthSecret,
  returnTargetFromValidatedOAuthState,
} from '@/integrations/shared/oauth-state.util';
import {
  MCP_CONNECTOR_PROVIDERS,
  type McpConnectorProviderDefinition,
} from './mcp-connector-providers';
import {
  McpConnectorConfigurationError,
  McpConnectorNotConnectedError,
  type McpConnectorClientCredentials,
  type McpConnectorOAuthMetadata,
  type McpConnectorReturnTarget,
  type McpConnectorStatus,
} from './mcp-connectors.types';
import {
  createPkcePair,
  discoverAuthorization,
  fetchWithTimeout,
  type DiscoveredAuthorization,
} from './remote-mcp.client';

export const MCP_CONNECTOR_PROVIDER_LIST = Symbol('MCP_CONNECTOR_PROVIDER_LIST');

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const METADATA_CACHE_TTL_MS = 60 * 60 * 1000;
const REFRESH_SKEW_MS = 60_000;
const DESKTOP_RETURN_MARKER = '.desktop';

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

class OAuthTokenError extends Error {
  constructor(
    public readonly status: number,
    public readonly oauthError: string | undefined,
    body: string,
  ) {
    super(`OAuth token request failed (${status}): ${body.slice(0, 300)}`);
  }
}

/**
 * Per-user OAuth connections to vendors' remote MCP servers: discovery, client
 * registration (DCR or pre-registered), PKCE authorize/callback, refresh and
 * revoke. Generalizes the org-scoped PostHog MCP flow to any provider in
 * MCP_CONNECTOR_PROVIDERS.
 */
@Injectable()
export class McpConnectorsService {
  private readonly logger = new Logger(McpConnectorsService.name);
  private readonly timeoutMs: number;
  private readonly metadataCache = new Map<
    string,
    { expiresAt: number; value: DiscoveredAuthorization }
  >();
  private readonly inflightRefresh = new Map<string, Promise<string>>();
  private readonly listeners = new Set<(userId: string, provider: string) => void>();

  constructor(
    private readonly config: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    @Inject(MCP_CONNECTOR_PROVIDER_LIST)
    private readonly providers: readonly McpConnectorProviderDefinition[] = MCP_CONNECTOR_PROVIDERS,
  ) {
    this.timeoutMs = this.config.get('MCP_CONNECTORS_HTTP_TIMEOUT_MS') ?? 30_000;
  }

  listProviders(): readonly McpConnectorProviderDefinition[] {
    return this.providers;
  }

  getProvider(id: string): McpConnectorProviderDefinition | undefined {
    return this.providers.find((provider) => provider.id === id);
  }

  /** Called with (userId, provider) whenever a connection is created, changed or removed. */
  onConnectionChanged(listener: (userId: string, provider: string) => void): void {
    this.listeners.add(listener);
  }

  getConfigurationError(provider: McpConnectorProviderDefinition): string | null {
    if (provider.authMode !== 'preregistered') return null;
    const missing = [provider.clientIdConfigKey, provider.clientSecretConfigKey].filter(
      (key) => !key || !this.config.get(key),
    );
    return missing.length > 0
      ? `${provider.displayName} connector is not configured. Missing ${missing
          .map((key) => key ?? 'client config key')
          .join(', ')}.`
      : null;
  }

  async getStatuses(userId: string): Promise<McpConnectorStatus[]> {
    const rows = await this.drizzle.db
      .select()
      .from(userMcpConnections)
      .where(eq(userMcpConnections.userId, userId));
    const byProvider = new Map(rows.map((row) => [row.provider, row]));

    return this.providers.map((provider) => {
      const row = byProvider.get(provider.id);
      const connected = row?.status === 'connected';
      return {
        provider: provider.id,
        displayName: provider.displayName,
        serverUrl: provider.serverUrl,
        authMode: provider.authMode,
        available: this.getConfigurationError(provider) === null,
        connected,
        status: row ? (connected ? 'connected' : 'error') : 'disconnected',
        accountLabel: row?.accountLabel ?? null,
        scopes: row?.scopes ?? [],
        connectedAt: row?.connectedAt?.toISOString() ?? null,
        lastError: row?.lastError ?? null,
      };
    });
  }

  /** Providers the user has a usable (status=connected) connection to. */
  async getConnectedProviders(userId: string): Promise<McpConnectorProviderDefinition[]> {
    const rows = await this.drizzle.db
      .select({ provider: userMcpConnections.provider, status: userMcpConnections.status })
      .from(userMcpConnections)
      .where(eq(userMcpConnections.userId, userId));
    const connected = new Set(
      rows.filter((row) => row.status === 'connected').map((row) => row.provider),
    );
    return this.providers.filter((provider) => connected.has(provider.id));
  }

  async getOAuthUrl(
    userId: string,
    provider: McpConnectorProviderDefinition,
    options: { returnTo?: McpConnectorReturnTarget } = {},
  ): Promise<string> {
    const configurationError = this.getConfigurationError(provider);
    if (configurationError) throw new McpConnectorConfigurationError(configurationError);

    const metadata = await this.getAuthorizationMetadata(provider);
    if (
      metadata.codeChallengeMethodsSupported &&
      !metadata.codeChallengeMethodsSupported.includes('S256')
    ) {
      throw new Error(`${provider.displayName} authorization server does not support PKCE S256`);
    }

    const redirectUri = this.redirectUri(provider);
    const client = await this.resolveClient(provider, metadata, redirectUri);
    const pkce = createPkcePair();
    const rawState =
      options.returnTo === 'desktop'
        ? `${generateBoundOAuthState()}${DESKTOP_RETURN_MARKER}`
        : generateBoundOAuthState(options.returnTo);

    await this.drizzle.db.insert(userMcpOAuthStates).values({
      stateHash: hashOAuthSecret(rawState),
      userId,
      provider: provider.id,
      clientRegistrationEncrypted: this.tokenEncryption.encrypt(JSON.stringify(client)),
      codeVerifierEncrypted: this.tokenEncryption.encrypt(pkce.codeVerifier),
      redirectUri,
      resource: metadata.resource,
      oauthMetadata: this.storedMetadata(metadata),
      scopes: provider.scopes,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: client.clientId,
      redirect_uri: redirectUri,
      state: rawState,
      code_challenge: pkce.codeChallenge,
      code_challenge_method: 'S256',
      resource: metadata.resource,
    });
    if (provider.scopes.length > 0) params.set('scope', provider.scopes.join(' '));

    const separator = metadata.authorizationEndpoint.includes('?') ? '&' : '?';
    return `${metadata.authorizationEndpoint}${separator}${params.toString()}`;
  }

  /** Completes the OAuth redirect and returns where to send the browser next. */
  async handleCallback(
    provider: McpConnectorProviderDefinition,
    input: { code?: string; state?: string; error?: string },
  ): Promise<string> {
    if (!input.state) {
      return this.completeRedirect(provider, 'error', input.error ?? 'missing_params');
    }

    const [stateRow] = await this.drizzle.db
      .select()
      .from(userMcpOAuthStates)
      .where(
        and(
          eq(userMcpOAuthStates.stateHash, hashOAuthSecret(input.state)),
          eq(userMcpOAuthStates.provider, provider.id),
          isNull(userMcpOAuthStates.consumedAt),
          gt(userMcpOAuthStates.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!stateRow) {
      return this.completeRedirect(provider, 'error', 'expired_or_invalid_state');
    }

    // Only the full state that matched the stored hash may select a return target.
    const returnTo: McpConnectorReturnTarget | undefined = input.state.endsWith(
      DESKTOP_RETURN_MARKER,
    )
      ? 'desktop'
      : returnTargetFromValidatedOAuthState(input.state);

    await this.drizzle.db
      .update(userMcpOAuthStates)
      .set({ consumedAt: new Date() })
      .where(eq(userMcpOAuthStates.id, stateRow.id));

    if (input.error) return this.completeRedirect(provider, 'error', input.error, returnTo);
    if (!input.code) return this.completeRedirect(provider, 'error', 'missing_code', returnTo);

    const client = JSON.parse(
      this.tokenEncryption.decrypt(stateRow.clientRegistrationEncrypted),
    ) as McpConnectorClientCredentials;
    const oauthMetadata = stateRow.oauthMetadata as McpConnectorOAuthMetadata;

    try {
      const token = await this.tokenRequest(oauthMetadata.tokenEndpoint, client, {
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: stateRow.redirectUri,
        code_verifier: this.tokenEncryption.decrypt(stateRow.codeVerifierEncrypted),
        resource: stateRow.resource,
      });
      const accountLabel = await this.fetchAccountLabel(provider, token.access_token);

      const values = {
        serverUrl: provider.serverUrl,
        clientRegistrationEncrypted: stateRow.clientRegistrationEncrypted,
        oauthMetadata,
        accessTokenEncrypted: this.tokenEncryption.encrypt(token.access_token),
        refreshTokenEncrypted: token.refresh_token
          ? this.tokenEncryption.encrypt(token.refresh_token)
          : null,
        tokenType: token.token_type ?? 'Bearer',
        expiresAt: this.expiryFrom(token.expires_in),
        scopes: this.scopesFrom(token.scope, stateRow.scopes),
        accountLabel,
        status: 'connected',
        lastError: null,
        connectedAt: new Date(),
        updatedAt: new Date(),
      };
      await this.drizzle.db
        .insert(userMcpConnections)
        .values({ userId: stateRow.userId, provider: provider.id, ...values })
        .onConflictDoUpdate({
          target: [userMcpConnections.userId, userMcpConnections.provider],
          set: values,
        });
      this.notifyChanged(stateRow.userId, provider.id);

      return this.completeRedirect(provider, 'success', undefined, returnTo);
    } catch (error) {
      if (error instanceof OAuthTokenError && error.oauthError === 'invalid_client') {
        // The persisted DCR client was rejected; register a fresh one next time.
        await this.forgetRegistration(provider, oauthMetadata.issuer, stateRow.redirectUri);
      }
      this.logger.error(`${provider.displayName} MCP OAuth callback failed: ${String(error)}`);
      return this.completeRedirect(provider, 'error', 'oauth_exchange_failed', returnTo);
    }
  }

  /** Revokes tokens where the authorization server supports it, then deletes the connection. */
  async disconnect(userId: string, provider: McpConnectorProviderDefinition): Promise<void> {
    const connection = await this.findConnection(userId, provider.id);
    if (!connection) return;

    const metadata = connection.oauthMetadata as McpConnectorOAuthMetadata;
    if (metadata.revocationEndpoint) {
      const client = this.decryptClient(connection);
      const tokens: Array<[string, string]> = [];
      if (connection.refreshTokenEncrypted) {
        tokens.push([
          this.tokenEncryption.decrypt(connection.refreshTokenEncrypted),
          'refresh_token',
        ]);
      }
      tokens.push([this.tokenEncryption.decrypt(connection.accessTokenEncrypted), 'access_token']);
      for (const [token, hint] of tokens) {
        await this.revoke(metadata.revocationEndpoint, client, token, hint).catch((error) =>
          this.logger.warn(`${provider.displayName} token revocation failed: ${String(error)}`),
        );
      }
    }

    await this.drizzle.db
      .delete(userMcpConnections)
      .where(eq(userMcpConnections.id, connection.id));
    this.notifyChanged(userId, provider.id);
  }

  /**
   * Returns a usable access token, refreshing it when it expires within a
   * minute (or when `forceRefresh` is set after an upstream 401).
   */
  async getAccessToken(
    userId: string,
    provider: McpConnectorProviderDefinition,
    options: { forceRefresh?: boolean } = {},
  ): Promise<string> {
    const connection = await this.findConnection(userId, provider.id);
    if (!connection) throw new McpConnectorNotConnectedError(provider.id);
    if (connection.status !== 'connected') {
      throw new McpConnectorNotConnectedError(provider.id, 'reconnect_required');
    }

    const expiresAt = connection.expiresAt?.getTime();
    const fresh = expiresAt === undefined || expiresAt > Date.now() + REFRESH_SKEW_MS;
    if (!options.forceRefresh && fresh) {
      return this.tokenEncryption.decrypt(connection.accessTokenEncrypted);
    }
    if (!connection.refreshTokenEncrypted) {
      if (!options.forceRefresh && expiresAt !== undefined && expiresAt > Date.now()) {
        return this.tokenEncryption.decrypt(connection.accessTokenEncrypted);
      }
      await this.markReconnectRequired(connection, 'access token expired and no refresh token');
      throw new McpConnectorNotConnectedError(provider.id, 'reconnect_required');
    }

    // Refresh tokens may rotate; never run two refreshes for one connection at once.
    const key = `${userId}:${provider.id}`;
    const pending = this.inflightRefresh.get(key);
    if (pending) return pending;
    const refresh = this.refresh(connection, provider).finally(() =>
      this.inflightRefresh.delete(key),
    );
    this.inflightRefresh.set(key, refresh);
    return refresh;
  }

  private async refresh(
    connection: UserMcpConnection,
    provider: McpConnectorProviderDefinition,
  ): Promise<string> {
    const metadata = connection.oauthMetadata as McpConnectorOAuthMetadata;
    const client = this.decryptClient(connection);
    let token: TokenResponse;
    try {
      token = await this.tokenRequest(metadata.tokenEndpoint, client, {
        grant_type: 'refresh_token',
        refresh_token: this.tokenEncryption.decrypt(connection.refreshTokenEncrypted!),
        resource: metadata.resource ?? connection.serverUrl,
      });
    } catch (error) {
      if (error instanceof OAuthTokenError && error.status >= 400 && error.status < 500) {
        await this.markReconnectRequired(connection, error.oauthError ?? 'refresh_failed');
        throw new McpConnectorNotConnectedError(provider.id, 'reconnect_required');
      }
      throw error;
    }

    await this.drizzle.db
      .update(userMcpConnections)
      .set({
        accessTokenEncrypted: this.tokenEncryption.encrypt(token.access_token),
        refreshTokenEncrypted: token.refresh_token
          ? this.tokenEncryption.encrypt(token.refresh_token)
          : connection.refreshTokenEncrypted,
        tokenType: token.token_type ?? connection.tokenType,
        expiresAt: this.expiryFrom(token.expires_in),
        scopes: this.scopesFrom(token.scope, connection.scopes),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(userMcpConnections.id, connection.id));
    return token.access_token;
  }

  private async markReconnectRequired(connection: UserMcpConnection, reason: string) {
    await this.drizzle.db
      .update(userMcpConnections)
      .set({ status: 'error', lastError: reason, updatedAt: new Date() })
      .where(eq(userMcpConnections.id, connection.id));
    this.notifyChanged(connection.userId, connection.provider);
  }

  private async findConnection(
    userId: string,
    provider: string,
  ): Promise<UserMcpConnection | undefined> {
    const [row] = await this.drizzle.db
      .select()
      .from(userMcpConnections)
      .where(and(eq(userMcpConnections.userId, userId), eq(userMcpConnections.provider, provider)))
      .limit(1);
    return row;
  }

  private async getAuthorizationMetadata(
    provider: McpConnectorProviderDefinition,
  ): Promise<DiscoveredAuthorization> {
    const cached = this.metadataCache.get(provider.id);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const value = await discoverAuthorization(provider.serverUrl, this.timeoutMs);
    this.metadataCache.set(provider.id, { expiresAt: Date.now() + METADATA_CACHE_TTL_MS, value });
    return value;
  }

  private async resolveClient(
    provider: McpConnectorProviderDefinition,
    metadata: DiscoveredAuthorization,
    redirectUri: string,
  ): Promise<McpConnectorClientCredentials> {
    if (provider.authMode === 'preregistered') {
      return {
        clientId: this.config.get(provider.clientIdConfigKey!) as string,
        clientSecret: this.config.get(provider.clientSecretConfigKey!) as string,
        tokenEndpointAuthMethod: provider.tokenEndpointAuthMethod ?? 'client_secret_post',
      };
    }

    const [existing] = await this.drizzle.db
      .select()
      .from(remoteMcpClientRegistrations)
      .where(
        and(
          eq(remoteMcpClientRegistrations.provider, provider.id),
          eq(remoteMcpClientRegistrations.issuer, metadata.issuer),
          eq(remoteMcpClientRegistrations.redirectUri, redirectUri),
        ),
      )
      .limit(1);
    const secretExpiry = existing?.clientSecretExpiresAt?.getTime();
    if (existing && (secretExpiry === undefined || secretExpiry > Date.now() + REFRESH_SKEW_MS)) {
      return JSON.parse(
        this.tokenEncryption.decrypt(existing.registrationEncrypted),
      ) as McpConnectorClientCredentials;
    }

    if (!metadata.registrationEndpoint) {
      throw new Error(`${provider.displayName} authorization server does not offer registration`);
    }
    const client = await this.registerClient(metadata, redirectUri);
    const values = {
      clientId: client.credentials.clientId,
      registrationEncrypted: this.tokenEncryption.encrypt(JSON.stringify(client.credentials)),
      clientSecretExpiresAt: client.secretExpiresAt,
      updatedAt: new Date(),
    };
    await this.drizzle.db
      .insert(remoteMcpClientRegistrations)
      .values({ provider: provider.id, issuer: metadata.issuer, redirectUri, ...values })
      .onConflictDoUpdate({
        target: [
          remoteMcpClientRegistrations.provider,
          remoteMcpClientRegistrations.issuer,
          remoteMcpClientRegistrations.redirectUri,
        ],
        set: values,
      });
    return client.credentials;
  }

  private async registerClient(
    metadata: DiscoveredAuthorization,
    redirectUri: string,
  ): Promise<{ credentials: McpConnectorClientCredentials; secretExpiresAt: Date | null }> {
    const supported = metadata.tokenEndpointAuthMethodsSupported;
    const requestedAuthMethod =
      !supported || supported.includes('none')
        ? 'none'
        : supported.includes('client_secret_post')
          ? 'client_secret_post'
          : 'client_secret_basic';

    const response = await fetchWithTimeout(
      metadata.registrationEndpoint!,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: 'Collabute',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: requestedAuthMethod,
        }),
      },
      this.timeoutMs,
    );
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Client registration failed (${response.status}): ${text.slice(0, 300)}`);
    }
    const body = JSON.parse(text) as {
      client_id?: string;
      client_secret?: string;
      client_secret_expires_at?: number;
      token_endpoint_auth_method?: string;
    };
    if (!body.client_id) throw new Error('Client registration returned no client_id');

    const authMethod = body.token_endpoint_auth_method ?? requestedAuthMethod;
    return {
      credentials: {
        clientId: body.client_id,
        clientSecret: body.client_secret,
        tokenEndpointAuthMethod:
          authMethod === 'client_secret_basic' || authMethod === 'client_secret_post'
            ? authMethod
            : body.client_secret
              ? 'client_secret_post'
              : 'none',
      },
      secretExpiresAt: body.client_secret_expires_at
        ? new Date(body.client_secret_expires_at * 1000)
        : null,
    };
  }

  private async forgetRegistration(
    provider: McpConnectorProviderDefinition,
    issuer: string,
    redirectUri: string,
  ): Promise<void> {
    if (provider.authMode !== 'dcr') return;
    await this.drizzle.db
      .delete(remoteMcpClientRegistrations)
      .where(
        and(
          eq(remoteMcpClientRegistrations.provider, provider.id),
          eq(remoteMcpClientRegistrations.issuer, issuer),
          eq(remoteMcpClientRegistrations.redirectUri, redirectUri),
        ),
      )
      .catch(() => undefined);
  }

  private async tokenRequest(
    tokenEndpoint: string,
    client: McpConnectorClientCredentials,
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const { body, headers } = this.clientAuthenticatedForm(client, params);
    const response = await fetchWithTimeout(
      tokenEndpoint,
      { method: 'POST', headers, body },
      this.timeoutMs,
    );
    const text = await response.text();
    if (!response.ok) {
      let oauthError: string | undefined;
      try {
        oauthError = (JSON.parse(text) as { error?: string }).error;
      } catch {
        oauthError = undefined;
      }
      throw new OAuthTokenError(response.status, oauthError, text);
    }
    const token = JSON.parse(text) as TokenResponse;
    if (!token.access_token) throw new OAuthTokenError(response.status, 'no_access_token', text);
    return token;
  }

  private async revoke(
    revocationEndpoint: string,
    client: McpConnectorClientCredentials,
    token: string,
    tokenTypeHint: string,
  ): Promise<void> {
    const { body, headers } = this.clientAuthenticatedForm(client, {
      token,
      token_type_hint: tokenTypeHint,
    });
    const response = await fetchWithTimeout(
      revocationEndpoint,
      { method: 'POST', headers, body },
      this.timeoutMs,
    );
    if (!response.ok) throw new Error(`revocation returned ${response.status}`);
  }

  private clientAuthenticatedForm(
    client: McpConnectorClientCredentials,
    params: Record<string, string>,
  ): { body: URLSearchParams; headers: Record<string, string> } {
    const body = new URLSearchParams(params);
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };
    if (client.tokenEndpointAuthMethod === 'client_secret_basic' && client.clientSecret) {
      const credentials = `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`;
      headers.Authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
    } else {
      body.set('client_id', client.clientId);
      if (client.clientSecret) body.set('client_secret', client.clientSecret);
    }
    return { body, headers };
  }

  private async fetchAccountLabel(
    provider: McpConnectorProviderDefinition,
    accessToken: string,
  ): Promise<string | null> {
    try {
      const metadata = await this.getAuthorizationMetadata(provider);
      if (!metadata.userinfoEndpoint) return null;
      const response = await fetchWithTimeout(
        metadata.userinfoEndpoint,
        { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } },
        this.timeoutMs,
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as Record<string, unknown>;
      for (const key of ['email', 'name', 'preferred_username']) {
        const value = payload[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
      return null;
    } catch {
      return null;
    }
  }

  private decryptClient(connection: UserMcpConnection): McpConnectorClientCredentials {
    return JSON.parse(
      this.tokenEncryption.decrypt(connection.clientRegistrationEncrypted),
    ) as McpConnectorClientCredentials;
  }

  private storedMetadata(metadata: DiscoveredAuthorization): McpConnectorOAuthMetadata {
    return {
      issuer: metadata.issuer,
      resource: metadata.resource,
      tokenEndpoint: metadata.tokenEndpoint,
      revocationEndpoint: metadata.revocationEndpoint ?? null,
    };
  }

  private expiryFrom(expiresIn: number | undefined): Date | null {
    return typeof expiresIn === 'number' && expiresIn > 0
      ? new Date(Date.now() + expiresIn * 1000)
      : null;
  }

  private scopesFrom(scope: string | undefined, fallback: string[]): string[] {
    return scope ? scope.split(/\s+/).filter(Boolean) : fallback;
  }

  private notifyChanged(userId: string, provider: string): void {
    for (const listener of this.listeners) listener(userId, provider);
  }

  private redirectUri(provider: McpConnectorProviderDefinition): string {
    const base =
      this.config.get('MCP_CONNECTORS_REDIRECT_BASE_URL') ??
      this.config.get('APP_URL') ??
      'http://localhost:8080';
    return `${base.replace(/\/+$/, '')}/api/mcp-connectors/${provider.id}/oauth/callback`;
  }

  private completeRedirect(
    provider: McpConnectorProviderDefinition,
    status: 'success' | 'error',
    error?: string,
    returnTo?: McpConnectorReturnTarget,
  ): string {
    const integration = `mcp_${provider.id}` as const;
    if (returnTo === 'desktop') {
      const params = new URLSearchParams({ integration, status });
      if (status === 'error') params.set('error', safeOAuthErrorCode(error));
      return `collabute://open?${params.toString()}`;
    }
    if (returnTo === 'mobile') {
      return mobileOAuthCompletionUri(integration, status, error);
    }
    const params = new URLSearchParams({ provider: integration, status });
    if (status === 'error') params.set('error', safeOAuthErrorCode(error));
    return `${this.frontendUrl()}/app/integrations?${params.toString()}`;
  }

  private frontendUrl(): string {
    const configured = this.config.get('FRONTEND_URL');
    const isProduction = this.config.get('NODE_ENV') === 'production';
    const loopback = configured
      ? ['localhost', '127.0.0.1', '[::1]'].includes(new URL(configured).hostname)
      : true;
    const base =
      !isProduction || (configured && !loopback)
        ? (configured ?? 'http://localhost:3000')
        : (this.config.get('LANDING_URL') ?? 'https://collabute.ai');
    return base.replace(/\/+$/, '');
  }
}
