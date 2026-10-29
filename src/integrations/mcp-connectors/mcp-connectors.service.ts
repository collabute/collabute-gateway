import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  remoteMcpClientRegistrations,
  userMcpConnections,
  userMcpOAuthStates,
  userMcpPendingConnections,
  type UserMcpConnection,
  type UserMcpPendingConnection,
} from '@/database/schema';
import { createId } from '@/database/schema/utils';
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
  McpConnectorClaimError,
  McpConnectorConfigurationError,
  McpConnectorNotConnectedError,
  McpConnectorUnavailableError,
  type McpConnectorClientCredentials,
  type McpConnectorOAuthMetadata,
  type McpConnectorReturnTarget,
  type McpConnectorStatus,
} from './mcp-connectors.types';
import {
  createPkcePair,
  discoverAuthorization,
  remoteFetch,
  type DiscoveredAuthorization,
  type RemoteMcpNetworkPolicy,
} from './remote-mcp.client';

export const MCP_CONNECTOR_PROVIDER_LIST = Symbol('MCP_CONNECTOR_PROVIDER_LIST');
/** Optional override of DNS resolution for outbound connector requests (tests). */
export const MCP_CONNECTOR_HOST_RESOLVER = Symbol('MCP_CONNECTOR_HOST_RESOLVER');

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const CLAIM_TTL_MS = 10 * 60 * 1000;
const METADATA_CACHE_TTL_MS = 60 * 60 * 1000;
const REFRESH_SKEW_MS = 60_000;
/** Budget for one refresh token request: DNS check, connect and body. */
const REFRESH_TIMEOUT_MS = 10_000;
/** How long a refresh lease lasts; well past REFRESH_TIMEOUT_MS. Millisecond precision so it can be compared exactly. */
const REFRESH_LEASE_UNTIL = sql`date_trunc('milliseconds', now() + interval '20 seconds')`;
/** How long a caller waits for another instance's refresh before giving up (retryable). */
const REFRESH_LEASE_WAIT_MS = 10_000;
const REFRESH_LEASE_POLL_MS = 200;
/** Rows one sweep statement deletes, and how many such batches one sweep runs. */
const SWEEP_BATCH_SIZE = 100;
const SWEEP_MAX_BATCHES = 10;
/** Desktop return markers, bound into the state hash like the shared mobile/web ones. */
const DESKTOP_RETURN_MARKERS = {
  desktop: '.desktop',
  'desktop-dev': '.desktop-dev',
} as const satisfies Record<DesktopReturnTarget, string>;
/** URL scheme each desktop build registers; the DEV build only has `collabute-dev://`. */
const DESKTOP_SCHEMES = {
  desktop: 'collabute',
  'desktop-dev': 'collabute-dev',
} as const satisfies Record<DesktopReturnTarget, string>;
/** OAuth errors on refresh that mean the grant is gone; anything else is transient. */
const TERMINAL_REFRESH_ERRORS = new Set(['invalid_grant', 'invalid_client']);

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

/** A failed token endpoint call. Carries the OAuth error code only, never the body. */
class OAuthTokenError extends Error {
  public readonly oauthError: string | undefined;

  constructor(
    public readonly status: number,
    oauthError: string | undefined,
  ) {
    const code = oauthError && /^[a-z0-9_.-]{1,64}$/i.test(oauthError) ? oauthError : undefined;
    super(`OAuth token request failed (${status}${code ? `: ${code}` : ''})`);
    this.oauthError = code;
  }

  get terminal(): boolean {
    return (
      (this.status === 400 || this.status === 401) &&
      this.oauthError !== undefined &&
      TERMINAL_REFRESH_ERRORS.has(this.oauthError)
    );
  }
}

type RefreshOutcome =
  | { kind: 'token'; accessToken: string }
  | { kind: 'not_connected' }
  | { kind: 'reconnect_required'; marked: boolean };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type DesktopReturnTarget = Extract<McpConnectorReturnTarget, 'desktop' | 'desktop-dev'>;

function isDesktopReturnTarget(
  returnTo: McpConnectorReturnTarget | undefined,
): returnTo is DesktopReturnTarget {
  return returnTo === 'desktop' || returnTo === 'desktop-dev';
}

/**
 * Reads a desktop return target only after the full state matched its stored
 * hash. Never call this on an unvalidated callback value.
 */
function desktopReturnTargetFromValidatedState(
  validatedState: string,
): DesktopReturnTarget | undefined {
  if (validatedState.endsWith(DESKTOP_RETURN_MARKERS['desktop-dev'])) return 'desktop-dev';
  if (validatedState.endsWith(DESKTOP_RETURN_MARKERS.desktop)) return 'desktop';
  return undefined;
}

/**
 * Per-user OAuth connections to vendors' remote MCP servers: discovery, client
 * registration (DCR or pre-registered), PKCE authorize/callback, claim,
 * refresh and revoke. Generalizes the org-scoped PostHog MCP flow to any
 * provider in MCP_CONNECTOR_PROVIDERS.
 *
 * The OAuth callback is public, so it never attaches a grant to an account by
 * itself: it parks the tokens in user_mcp_pending_connections and hands the
 * browser a one-time claim code. The app then calls `claim` with the signed-in
 * user, which must be the user who started the connect.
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
    @Optional()
    @Inject(MCP_CONNECTOR_HOST_RESOLVER)
    private readonly resolveHost?: (hostname: string) => Promise<string[]>,
  ) {
    this.timeoutMs = this.config.get('MCP_CONNECTORS_HTTP_TIMEOUT_MS') ?? 30_000;
  }

  /** Rules for every outbound connector request (see RemoteMcpNetworkPolicy). */
  get networkPolicy(): RemoteMcpNetworkPolicy {
    return {
      timeoutMs: this.timeoutMs,
      allowLoopback: this.config.get('NODE_ENV') !== 'production',
      resolveHost: this.resolveHost,
    };
  }

  /** Refreshes run on a request path and other callers wait on them: keep them short. */
  private get refreshPolicy(): RemoteMcpNetworkPolicy {
    return { ...this.networkPolicy, timeoutMs: Math.min(this.timeoutMs, REFRESH_TIMEOUT_MS) };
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

    await this.sweepExpired(userId);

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
    const rawState = isDesktopReturnTarget(options.returnTo)
      ? `${generateBoundOAuthState()}${DESKTOP_RETURN_MARKERS[options.returnTo]}`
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

  /**
   * Completes the OAuth redirect and returns where to send the browser next.
   * On success the grant is only parked: the redirect carries a one-time
   * `claim` code the app must pass to `claim` while signed in.
   */
  async handleCallback(
    provider: McpConnectorProviderDefinition,
    input: { code?: string; state?: string; error?: string },
  ): Promise<string> {
    if (!input.state) {
      return this.completeRedirect(provider, 'error', { error: input.error ?? 'missing_params' });
    }

    // One statement both checks and consumes the state, so two callbacks with
    // the same state can never both get past this point.
    const [stateRow] = await this.drizzle.db
      .update(userMcpOAuthStates)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(userMcpOAuthStates.stateHash, hashOAuthSecret(input.state)),
          eq(userMcpOAuthStates.provider, provider.id),
          isNull(userMcpOAuthStates.consumedAt),
          gt(userMcpOAuthStates.expiresAt, new Date()),
        ),
      )
      .returning();

    if (!stateRow) {
      return this.completeRedirect(provider, 'error', { error: 'expired_or_invalid_state' });
    }

    // Only the full state that matched the stored hash may select a return target.
    const returnTo: McpConnectorReturnTarget | undefined =
      desktopReturnTargetFromValidatedState(input.state) ??
      returnTargetFromValidatedOAuthState(input.state);

    if (input.error) {
      return this.completeRedirect(provider, 'error', { error: input.error, returnTo });
    }
    if (!input.code) {
      return this.completeRedirect(provider, 'error', { error: 'missing_code', returnTo });
    }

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

      const claim = randomBytes(32).toString('base64url');
      await this.drizzle.db.insert(userMcpPendingConnections).values({
        claimCodeHash: hashOAuthSecret(claim),
        userId: stateRow.userId,
        provider: provider.id,
        serverUrl: provider.serverUrl,
        clientRegistrationEncrypted: stateRow.clientRegistrationEncrypted,
        oauthMetadata,
        accessTokenEncrypted: this.tokenEncryption.encrypt(token.access_token),
        refreshTokenEncrypted: token.refresh_token
          ? this.tokenEncryption.encrypt(token.refresh_token)
          : null,
        tokenType: token.token_type ?? 'Bearer',
        tokenExpiresAt: this.expiryFrom(token.expires_in),
        scopes: this.scopesFrom(token.scope, stateRow.scopes),
        accountLabel,
        expiresAt: new Date(Date.now() + CLAIM_TTL_MS),
      });

      return this.completeRedirect(provider, 'pending', { claim, returnTo });
    } catch (error) {
      if (error instanceof OAuthTokenError && error.oauthError === 'invalid_client') {
        // The persisted DCR client was rejected; register a fresh one next time.
        await this.forgetRegistration(
          provider,
          oauthMetadata.issuer,
          stateRow.redirectUri,
          client.clientId,
        );
      }
      this.logger.error(`${provider.displayName} MCP OAuth callback failed: ${String(error)}`);
      return this.completeRedirect(provider, 'error', {
        error: 'oauth_exchange_failed',
        returnTo,
      });
    }
  }

  /**
   * Activates a pending grant for the signed-in user. The claim code is
   * single-use: it is deleted whether or not the claim succeeds. A claim by
   * anyone other than the user who started the connect is refused and the
   * grant is revoked, so a connect link sent to someone else can never attach
   * their account to the sender.
   */
  async claim(
    userId: string,
    provider: McpConnectorProviderDefinition,
    claim: string,
  ): Promise<McpConnectorStatus> {
    const [pending] = await this.drizzle.db
      .delete(userMcpPendingConnections)
      .where(
        and(
          eq(userMcpPendingConnections.claimCodeHash, hashOAuthSecret(claim)),
          eq(userMcpPendingConnections.provider, provider.id),
        ),
      )
      .returning();
    if (!pending) throw new McpConnectorClaimError('invalid');

    if (pending.expiresAt.getTime() <= Date.now()) {
      await this.revokeTokens(provider, [pending]);
      throw new McpConnectorClaimError('expired');
    }
    if (pending.userId !== userId) {
      this.logger.warn(
        `${provider.displayName} MCP claim by user ${userId} refused: started by another user; grant revoked`,
      );
      await this.revokeTokens(provider, [pending]);
      throw new McpConnectorClaimError('forbidden');
    }

    const values = {
      serverUrl: pending.serverUrl,
      clientRegistrationEncrypted: pending.clientRegistrationEncrypted,
      oauthMetadata: pending.oauthMetadata,
      accessTokenEncrypted: pending.accessTokenEncrypted,
      refreshTokenEncrypted: pending.refreshTokenEncrypted,
      tokenType: pending.tokenType,
      expiresAt: pending.tokenExpiresAt,
      scopes: pending.scopes,
      accountLabel: pending.accountLabel,
      status: 'connected',
      lastError: null,
      revision: createId(),
      refreshLockUntil: null,
      connectedAt: new Date(),
      updatedAt: new Date(),
    };
    // The row lock makes `previous` the tokens actually replaced: a refresh
    // that writes after this commits fails its revision guard instead. FOR
    // UPDATE locks nothing when there is no row yet, so the advisory lock
    // serializes claims for the same (user, provider): a second first-time
    // claim sees the first one's row and revokes its tokens.
    const previous = await this.drizzle.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`mcp_connector_claim:${userId}:${provider.id}`}))`,
      );
      const [existing] = await tx
        .select()
        .from(userMcpConnections)
        .where(
          and(eq(userMcpConnections.userId, userId), eq(userMcpConnections.provider, provider.id)),
        )
        .for('update');
      await tx
        .insert(userMcpConnections)
        .values({ userId, provider: provider.id, ...values })
        .onConflictDoUpdate({
          target: [userMcpConnections.userId, userMcpConnections.provider],
          set: values,
        });
      return existing;
    });
    this.notifyChanged(userId, provider.id);
    // The replaced grant is no longer reachable; revoke what isn't reused.
    if (previous) await this.revokeTokens(provider, [previous], this.tokensOf(pending));

    const statuses = await this.getStatuses(userId);
    return statuses.find((status) => status.provider === provider.id)!;
  }

  /** Deletes the connection, then revokes its tokens where the authorization server supports it. */
  async disconnect(userId: string, provider: McpConnectorProviderDefinition): Promise<void> {
    const connection = await this.findConnection(userId, provider.id);
    if (!connection) return;

    // Delete first and revoke what the delete returned, which has the newest
    // stored tokens; the tokens read above are revoked too in case they were
    // rotated meanwhile. A refresh still in flight finds no row to write to and
    // revokes the tokens it got.
    const deleted = await this.drizzle.db
      .delete(userMcpConnections)
      .where(eq(userMcpConnections.id, connection.id))
      .returning();
    this.notifyChanged(userId, provider.id);
    await this.revokeTokens(provider, [connection, ...deleted]);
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
    if (!options.forceRefresh && this.isFresh(connection)) {
      return this.tokenEncryption.decrypt(connection.accessTokenEncrypted);
    }
    if (!connection.refreshTokenEncrypted) {
      if (!options.forceRefresh && !this.isExpired(connection)) {
        return this.tokenEncryption.decrypt(connection.accessTokenEncrypted);
      }
      if (
        await this.markReconnectRequired(connection, 'access token expired and no refresh token')
      ) {
        throw new McpConnectorNotConnectedError(provider.id, 'reconnect_required');
      }
      // The row changed since it was read (e.g. a reconnect); use what is there now.
      return this.getAccessToken(userId, provider);
    }

    // Saves a round trip when calls in this process race; the lease in
    // `refresh` is what keeps processes from refreshing the same grant twice.
    const key = `${userId}:${provider.id}`;
    const pending = this.inflightRefresh.get(key);
    if (pending) return pending;
    const refresh = this.refresh(connection, provider).finally(() =>
      this.inflightRefresh.delete(key),
    );
    this.inflightRefresh.set(key, refresh);
    return refresh;
  }

  /**
   * Refreshes under a lease on the connection row (`refresh_lock_until`), so
   * only one refresh per grant runs at a time across gateway instances, without
   * holding a transaction or pool connection over the token request. A caller
   * that can't take the lease polls the row for up to REFRESH_LEASE_WAIT_MS and
   * uses the rotated token, or fails with a retryable error. Writes are guarded
   * by the `revision` that was leased and clear the lease only while it is still
   * ours, so a holder whose lease lapsed never clears a lease another instance
   * has taken since. Fresh tokens are stored even after the lease lapsed, as
   * long as nothing else changed the row: with rotating refresh tokens the old
   * one is already spent, so dropping the new one would force a reconnect.
   */
  private async refresh(
    stale: UserMcpConnection,
    provider: McpConnectorProviderDefinition,
  ): Promise<string> {
    const outcome = await this.refreshOutcome(stale, provider);
    switch (outcome.kind) {
      case 'token':
        return outcome.accessToken;
      case 'not_connected':
        throw new McpConnectorNotConnectedError(provider.id);
      case 'reconnect_required':
        if (outcome.marked) this.notifyChanged(stale.userId, stale.provider);
        throw new McpConnectorNotConnectedError(provider.id, 'reconnect_required');
    }
  }

  private async refreshOutcome(
    stale: UserMcpConnection,
    provider: McpConnectorProviderDefinition,
  ): Promise<RefreshOutcome> {
    const deadline = Date.now() + REFRESH_LEASE_WAIT_MS;
    for (;;) {
      const [leased] = await this.drizzle.db
        .update(userMcpConnections)
        .set({ refreshLockUntil: REFRESH_LEASE_UNTIL })
        .where(
          and(
            eq(userMcpConnections.id, stale.id),
            or(
              isNull(userMcpConnections.refreshLockUntil),
              lt(userMcpConnections.refreshLockUntil, sql`now()`),
            ),
          ),
        )
        .returning();
      if (leased) return this.refreshUnderLease(leased, stale, provider);

      // Another instance is refreshing (or the row is gone): see what it left.
      const [current] = await this.drizzle.db
        .select()
        .from(userMcpConnections)
        .where(eq(userMcpConnections.id, stale.id));
      const settled = this.settledWithoutRefresh(current, stale);
      if (settled) return settled;
      if (Date.now() >= deadline) {
        this.logger.warn(
          `${provider.displayName} MCP token refresh is still running elsewhere; retry later`,
        );
        throw new McpConnectorUnavailableError(provider.id);
      }
      await sleep(REFRESH_LEASE_POLL_MS);
    }
  }

  /** The outcome when no refresh is needed (or possible), or null to refresh. */
  private settledWithoutRefresh(
    current: UserMcpConnection | undefined,
    stale: UserMcpConnection,
  ): RefreshOutcome | null {
    if (!current) return { kind: 'not_connected' };
    if (current.status !== 'connected') return { kind: 'reconnect_required', marked: false };
    // Someone else already rotated the tokens.
    if (current.revision !== stale.revision && !this.isExpired(current)) {
      return {
        kind: 'token',
        accessToken: this.tokenEncryption.decrypt(current.accessTokenEncrypted),
      };
    }
    if (!current.refreshTokenEncrypted) return { kind: 'reconnect_required', marked: false };
    return null;
  }

  private async refreshUnderLease(
    current: UserMcpConnection,
    stale: UserMcpConnection,
    provider: McpConnectorProviderDefinition,
  ): Promise<RefreshOutcome> {
    // Set once a revision-guarded write has cleared the lease itself.
    let leaseCleared = false;
    try {
      const settled = this.settledWithoutRefresh(current, stale);
      if (settled) return settled;

      const metadata = current.oauthMetadata as McpConnectorOAuthMetadata;
      const client = this.decryptClient(current);
      let token: TokenResponse;
      try {
        token = await this.tokenRequest(
          metadata.tokenEndpoint,
          client,
          {
            grant_type: 'refresh_token',
            refresh_token: this.tokenEncryption.decrypt(current.refreshTokenEncrypted!),
            resource: metadata.resource ?? current.serverUrl,
          },
          this.refreshPolicy,
        );
      } catch (error) {
        if (!(error instanceof OAuthTokenError) || !error.terminal) {
          this.logger.warn(
            `${provider.displayName} MCP token refresh failed, will retry later: ${String(error)}`,
          );
          throw new McpConnectorUnavailableError(provider.id);
        }
        if (error.oauthError === 'invalid_client') {
          await this.forgetRegistration(
            provider,
            metadata.issuer,
            this.redirectUri(provider),
            client.clientId,
          );
        }
        const marked = await this.drizzle.db
          .update(userMcpConnections)
          .set({
            status: 'error',
            lastError: error.oauthError ?? 'refresh_failed',
            revision: createId(),
            refreshLockUntil: null,
            updatedAt: new Date(),
          })
          .where(this.sameRevisionAndLease(current))
          .returning({ id: userMcpConnections.id });
        leaseCleared = marked.length > 0;
        if (leaseCleared) return { kind: 'reconnect_required', marked: true };
        if (error.oauthError === 'invalid_grant' && (await this.anotherLeaseHolds(current))) {
          // Our lease lapsed and another instance is refreshing the same grant;
          // with rotating refresh tokens it may have spent the one we sent. It
          // decides whether the grant is gone, so retry rather than disconnect.
          this.logger.warn(
            `${provider.displayName} MCP token refresh got invalid_grant while another instance holds the lease; retry later`,
          );
          throw new McpConnectorUnavailableError(provider.id);
        }
        // The grant was replaced meanwhile (a reconnect): use the new one.
        return this.usableOutcome(await this.readConnection(current.id));
      }

      const updated = await this.drizzle.db
        .update(userMcpConnections)
        .set({
          accessTokenEncrypted: this.tokenEncryption.encrypt(token.access_token),
          refreshTokenEncrypted: token.refresh_token
            ? this.tokenEncryption.encrypt(token.refresh_token)
            : current.refreshTokenEncrypted,
          tokenType: token.token_type ?? current.tokenType,
          expiresAt: this.expiryFrom(token.expires_in),
          scopes: this.scopesFrom(token.scope, current.scopes),
          lastError: null,
          revision: createId(),
          refreshLockUntil: this.leaseClearedIfOurs(current),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(userMcpConnections.id, current.id),
            eq(userMcpConnections.revision, current.revision),
          ),
        )
        .returning({ id: userMcpConnections.id });
      leaseCleared = updated.length > 0;
      if (leaseCleared) return { kind: 'token', accessToken: token.access_token };

      const latest = await this.readConnection(current.id);
      if (!latest || latest.connectedAt.getTime() !== current.connectedAt.getTime()) {
        // A disconnect or reconnect replaced this grant: the tokens just issued
        // belong to nothing stored, so revoke them, and use the newer grant.
        await this.revokeTokens(
          provider,
          [
            {
              ...current,
              accessTokenEncrypted: this.tokenEncryption.encrypt(token.access_token),
              refreshTokenEncrypted: token.refresh_token
                ? this.tokenEncryption.encrypt(token.refresh_token)
                : null,
            },
          ],
          latest ? this.tokensOf(latest) : undefined,
        );
        return this.usableOutcome(latest);
      }
      // Same grant, changed by another instance whose lease outlived ours.
      // Revoking here could revoke the grant both share, so don't; use what it stored.
      //
      // One rare race remains: our lease lapsed mid-request, another instance
      // took it, sent the refresh token we had just spent, got invalid_grant
      // and marked the row reconnect_required. Our fresh tokens are then
      // dropped and the user has to reconnect. Accepted: the lease outlasts
      // the request timeout, so it takes a stalled process plus a concurrent
      // refresh in that window; the result is a visible reconnect prompt, not
      // a leaked or wrong token; and writing tokens over an error row could
      // revive a grant that really was revoked (many providers also revoke
      // the whole grant on refresh token reuse, which would kill ours anyway).
      return this.usableOutcome(latest);
    } finally {
      if (!leaseCleared) await this.releaseLease(current);
    }
  }

  /** Clears the lease `leased` holds; a no-op once it lapsed and someone else took it. */
  private async releaseLease(leased: UserMcpConnection): Promise<void> {
    if (!leased.refreshLockUntil) return;
    await this.drizzle.db
      .update(userMcpConnections)
      .set({ refreshLockUntil: null })
      .where(
        and(
          eq(userMcpConnections.id, leased.id),
          eq(userMcpConnections.refreshLockUntil, leased.refreshLockUntil),
        ),
      )
      .catch((error) =>
        this.logger.warn(`Releasing MCP refresh lease ${leased.id} failed: ${String(error)}`),
      );
  }

  /** `refresh_lock_until` cleared if it is still the lease `leased` took, else kept. */
  private leaseClearedIfOurs(leased: UserMcpConnection): SQL | null {
    if (!leased.refreshLockUntil) return null;
    return sql`CASE WHEN ${eq(userMcpConnections.refreshLockUntil, leased.refreshLockUntil)} THEN NULL ELSE ${userMcpConnections.refreshLockUntil} END`;
  }

  /** Whether the row still has `leased`'s revision and a live lease that isn't `leased`'s. */
  private async anotherLeaseHolds(leased: UserMcpConnection): Promise<boolean> {
    const [row] = await this.drizzle.db
      .select({ refreshLockUntil: userMcpConnections.refreshLockUntil })
      .from(userMcpConnections)
      .where(
        and(
          eq(userMcpConnections.id, leased.id),
          eq(userMcpConnections.revision, leased.revision),
          gt(userMcpConnections.refreshLockUntil, sql`now()`),
        ),
      );
    const holder = row?.refreshLockUntil;
    return holder ? holder.getTime() !== leased.refreshLockUntil?.getTime() : false;
  }

  /** Matches `leased` only while it has the same revision and still holds its lease. */
  private sameRevisionAndLease(leased: UserMcpConnection): SQL | undefined {
    return and(
      eq(userMcpConnections.id, leased.id),
      eq(userMcpConnections.revision, leased.revision),
      leased.refreshLockUntil
        ? eq(userMcpConnections.refreshLockUntil, leased.refreshLockUntil)
        : isNull(userMcpConnections.refreshLockUntil),
    );
  }

  private async readConnection(connectionId: string): Promise<UserMcpConnection | undefined> {
    const [row] = await this.drizzle.db
      .select()
      .from(userMcpConnections)
      .where(eq(userMcpConnections.id, connectionId));
    return row;
  }

  private usableOutcome(latest: UserMcpConnection | undefined): RefreshOutcome {
    if (!latest) return { kind: 'not_connected' };
    return latest.status === 'connected' && !this.isExpired(latest)
      ? { kind: 'token', accessToken: this.tokenEncryption.decrypt(latest.accessTokenEncrypted) }
      : { kind: 'reconnect_required', marked: false };
  }

  /** Marks the connection unusable unless it changed since it was read. Returns whether it did. */
  private async markReconnectRequired(
    connection: UserMcpConnection,
    reason: string,
  ): Promise<boolean> {
    const marked = await this.drizzle.db
      .update(userMcpConnections)
      .set({ status: 'error', lastError: reason, revision: createId(), updatedAt: new Date() })
      .where(
        and(
          eq(userMcpConnections.id, connection.id),
          eq(userMcpConnections.revision, connection.revision),
        ),
      )
      .returning({ id: userMcpConnections.id });
    if (marked.length === 0) return false;
    this.notifyChanged(connection.userId, connection.provider);
    return true;
  }

  private isFresh(connection: UserMcpConnection): boolean {
    const expiresAt = connection.expiresAt?.getTime();
    return expiresAt === undefined || expiresAt > Date.now() + REFRESH_SKEW_MS;
  }

  private isExpired(connection: UserMcpConnection): boolean {
    const expiresAt = connection.expiresAt?.getTime();
    return expiresAt !== undefined && expiresAt <= Date.now();
  }

  /**
   * Deletes expired or consumed OAuth states and expired pending grants,
   * revoking the latter. Runs for one user on each connect and for everyone
   * from McpConnectorsMaintenanceService. Works in batches of SWEEP_BATCH_SIZE,
   * at most SWEEP_MAX_BATCHES per table, so one run has bounded work; the next
   * run picks up the rest. Each pending grant is revoked by the caller whose
   * delete returned it, so concurrent sweeps never double-revoke.
   */
  async sweepExpired(userId?: string): Promise<{ states: number; pendingGrants: number }> {
    const now = new Date();
    let states = 0;
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch += 1) {
      const ids = await this.drizzle.db
        .select({ id: userMcpOAuthStates.id })
        .from(userMcpOAuthStates)
        .where(
          and(
            userId ? eq(userMcpOAuthStates.userId, userId) : undefined,
            or(lt(userMcpOAuthStates.expiresAt, now), isNotNull(userMcpOAuthStates.consumedAt)),
          ),
        )
        .limit(SWEEP_BATCH_SIZE);
      if (ids.length === 0) break;
      const deleted = await this.drizzle.db
        .delete(userMcpOAuthStates)
        .where(
          inArray(
            userMcpOAuthStates.id,
            ids.map((row) => row.id),
          ),
        )
        .returning({ id: userMcpOAuthStates.id });
      states += deleted.length;
      if (ids.length < SWEEP_BATCH_SIZE) break;
    }

    let pendingGrants = 0;
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch += 1) {
      const ids = await this.drizzle.db
        .select({ id: userMcpPendingConnections.id })
        .from(userMcpPendingConnections)
        .where(
          and(
            userId ? eq(userMcpPendingConnections.userId, userId) : undefined,
            lt(userMcpPendingConnections.expiresAt, now),
          ),
        )
        .limit(SWEEP_BATCH_SIZE);
      if (ids.length === 0) break;
      // A claim may have deleted some meanwhile; revoke only what this delete got.
      const expired = await this.drizzle.db
        .delete(userMcpPendingConnections)
        .where(
          inArray(
            userMcpPendingConnections.id,
            ids.map((row) => row.id),
          ),
        )
        .returning();
      for (const pending of expired) {
        const provider = this.getProvider(pending.provider);
        if (provider) await this.revokeTokens(provider, [pending]);
      }
      pendingGrants += expired.length;
      if (ids.length < SWEEP_BATCH_SIZE) break;
    }
    return { states, pendingGrants };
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
    const value = await discoverAuthorization(
      provider.serverUrl,
      provider.issuer,
      this.networkPolicy,
    );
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

    const response = await remoteFetch(
      metadata.registrationEndpoint!,
      'registration_endpoint',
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
      this.networkPolicy,
    );
    const text = response.text;
    if (!response.ok) throw new Error(`Client registration failed (${response.status})`);
    let body: {
      client_id?: string;
      client_secret?: string;
      client_secret_expires_at?: number;
      token_endpoint_auth_method?: string;
    };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw new Error('Client registration returned a response that is not JSON');
    }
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

  /**
   * Drops the stored DCR registration after the authorization server rejected
   * `clientId`, but only if it is still that client: a newer registration made
   * meanwhile is kept.
   */
  private async forgetRegistration(
    provider: McpConnectorProviderDefinition,
    issuer: string,
    redirectUri: string,
    clientId: string,
  ): Promise<void> {
    if (provider.authMode !== 'dcr') return;
    await this.drizzle.db
      .delete(remoteMcpClientRegistrations)
      .where(
        and(
          eq(remoteMcpClientRegistrations.provider, provider.id),
          eq(remoteMcpClientRegistrations.issuer, issuer),
          eq(remoteMcpClientRegistrations.redirectUri, redirectUri),
          eq(remoteMcpClientRegistrations.clientId, clientId),
        ),
      )
      .catch(() => undefined);
  }

  private async tokenRequest(
    tokenEndpoint: string,
    client: McpConnectorClientCredentials,
    params: Record<string, string>,
    policy: RemoteMcpNetworkPolicy = this.networkPolicy,
  ): Promise<TokenResponse> {
    const { body, headers } = this.clientAuthenticatedForm(client, params);
    const response = await remoteFetch(
      tokenEndpoint,
      'token_endpoint',
      { method: 'POST', headers, body },
      policy,
    );
    const text = response.text;
    let parsed: Record<string, unknown> | null = null;
    try {
      const value = JSON.parse(text) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const error = parsed?.error;
      throw new OAuthTokenError(response.status, typeof error === 'string' ? error : undefined);
    }
    if (!parsed) throw new OAuthTokenError(response.status, 'invalid_token_response');
    if (typeof parsed.access_token !== 'string' || !parsed.access_token) {
      throw new OAuthTokenError(response.status, 'no_access_token');
    }
    return parsed as unknown as TokenResponse;
  }

  /**
   * Best-effort revocation of each row's refresh and access tokens
   * (deduplicated), skipping any in `keep`.
   */
  private async revokeTokens(
    provider: McpConnectorProviderDefinition,
    rows: Array<UserMcpConnection | UserMcpPendingConnection>,
    keep: Iterable<string> = [],
  ): Promise<void> {
    const seen = new Set<string>(keep);
    for (const row of rows) {
      const metadata = row.oauthMetadata as McpConnectorOAuthMetadata;
      if (!metadata.revocationEndpoint) continue;
      const client = JSON.parse(
        this.tokenEncryption.decrypt(row.clientRegistrationEncrypted),
      ) as McpConnectorClientCredentials;
      const tokens: Array<[string, string]> = [];
      if (row.refreshTokenEncrypted) {
        tokens.push([this.tokenEncryption.decrypt(row.refreshTokenEncrypted), 'refresh_token']);
      }
      tokens.push([this.tokenEncryption.decrypt(row.accessTokenEncrypted), 'access_token']);
      for (const [token, hint] of tokens) {
        if (seen.has(token)) continue;
        seen.add(token);
        await this.revoke(metadata.revocationEndpoint, client, token, hint).catch((error) =>
          this.logger.warn(`${provider.displayName} token revocation failed: ${String(error)}`),
        );
      }
    }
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
    const response = await remoteFetch(
      revocationEndpoint,
      'revocation_endpoint',
      { method: 'POST', headers, body },
      this.networkPolicy,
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
      const response = await remoteFetch(
        metadata.userinfoEndpoint,
        'userinfo_endpoint',
        { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } },
        this.networkPolicy,
      );
      if (!response.ok) return null;
      const payload = JSON.parse(response.text) as Record<string, unknown>;
      for (const key of ['email', 'name', 'preferred_username']) {
        const value = payload[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
      return null;
    } catch {
      return null;
    }
  }

  /** A row's decrypted refresh and access tokens. */
  private tokensOf(row: UserMcpConnection | UserMcpPendingConnection): string[] {
    return [row.refreshTokenEncrypted, row.accessTokenEncrypted]
      .filter((value): value is string => Boolean(value))
      .map((value) => this.tokenEncryption.decrypt(value));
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

  /**
   * Where the browser goes after the callback. A successful grant returns
   * `status=pending&claim=<code>`; the app must POST the code to
   * /api/mcp-connectors/:provider/claim while signed in.
   */
  private completeRedirect(
    provider: McpConnectorProviderDefinition,
    status: 'pending' | 'error',
    options: { error?: string; claim?: string; returnTo?: McpConnectorReturnTarget },
  ): string {
    const integration = `mcp_${provider.id}` as const;
    const extra: Record<string, string> =
      status === 'pending' && options.claim ? { claim: options.claim } : {};
    if (options.returnTo === 'mobile') {
      return mobileOAuthCompletionUri(integration, status, options.error, extra);
    }
    const desktop = isDesktopReturnTarget(options.returnTo) ? options.returnTo : undefined;
    const params = desktop
      ? new URLSearchParams({ integration, status, ...extra })
      : new URLSearchParams({ provider: integration, status, ...extra });
    if (status === 'error') params.set('error', safeOAuthErrorCode(options.error));
    return desktop
      ? `${DESKTOP_SCHEMES[desktop]}://open?${params.toString()}`
      : `${this.frontendUrl()}/app/integrations?${params.toString()}`;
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
