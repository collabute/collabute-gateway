import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import {
  remoteMcpClientRegistrations,
  userMcpConnections,
  userMcpOAuthStates,
  userMcpPendingConnections,
} from '@/database/schema';
import { jsonResponse } from '../../../test/mocks/fake-remote-mcp';
import {
  ACME_PREREGISTERED,
  createConnectorFixture,
  LINEAR,
} from '../../../test/mocks/mcp-connectors-fixture';
import {
  McpConnectorClaimError,
  McpConnectorConfigurationError,
  McpConnectorNotConnectedError,
  McpConnectorUnavailableError,
  type McpConnectorReturnTarget,
} from './mcp-connectors.types';

const sha256 = (value: string, encoding: 'hex' | 'base64url') =>
  createHash('sha256').update(value).digest(encoding);

describe('McpConnectorsService', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function setup(options: Parameters<typeof createConnectorFixture>[0] = {}) {
    const fixture = createConnectorFixture(options);
    global.fetch = fixture.fetchMock as unknown as typeof fetch;
    return { ...fixture, service: fixture.createService() };
  }

  type Service = ReturnType<typeof setup>['service'];

  /** The claim code from a `status=pending` redirect. */
  const claimFrom = (redirect: string) => {
    const claim = new URL(redirect).searchParams.get('claim');
    if (!claim) throw new Error(`no claim in ${redirect}`);
    return claim;
  };

  /** getOAuthUrl + callback for `userId`; returns the pending redirect. */
  async function authorize(
    service: Service,
    userId: string,
    returnTo: McpConnectorReturnTarget = 'desktop',
    provider = LINEAR,
  ) {
    const url = new URL(await service.getOAuthUrl(userId, provider, { returnTo }));
    return service.handleCallback(provider, {
      code: 'auth-code',
      state: url.searchParams.get('state')!,
    });
  }

  describe('getOAuthUrl (DCR, Linear)', () => {
    it('discovers the authorization server from the 401 challenge and builds a PKCE URL', async () => {
      const { service, drizzle, requests } = setup();

      const url = new URL(await service.getOAuthUrl('user-1', LINEAR, { returnTo: 'web' }));

      expect(`${url.origin}${url.pathname}`).toBe('https://mcp.linear.app/authorize');
      expect(url.searchParams.get('client_id')).toBe('dcr-client-1');
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://api.example.com/api/mcp-connectors/linear/oauth/callback',
      );
      expect(url.searchParams.get('resource')).toBe('https://mcp.linear.app/mcp');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      // Linear's token endpoint rejects codes granted without a scope.
      expect(url.searchParams.get('scope')).toBe('read write');

      const state = url.searchParams.get('state')!;
      expect(state).toMatch(/\.web$/);
      const [stateRow] = drizzle.rows(userMcpOAuthStates);
      expect(stateRow).toMatchObject({
        stateHash: sha256(state, 'hex'),
        userId: 'user-1',
        provider: 'linear',
        resource: 'https://mcp.linear.app/mcp',
      });
      const verifier = String(stateRow.codeVerifierEncrypted).replace(/^enc:/, '');
      expect(sha256(verifier, 'base64url')).toBe(url.searchParams.get('code_challenge'));

      // Probe, challenge-advertised resource metadata, then AS metadata.
      expect(requests.map((r) => `${r.method} ${r.url}`).slice(0, 3)).toEqual([
        'POST https://mcp.linear.app/mcp',
        'GET https://mcp.linear.app/.well-known/oauth-protected-resource/mcp',
        'GET https://mcp.linear.app/.well-known/oauth-authorization-server',
      ]);
    });

    it('registers a public client once and reuses the persisted registration', async () => {
      const { service, drizzle, registrations, createService } = setup();

      await service.getOAuthUrl('user-1', LINEAR);
      await service.getOAuthUrl('user-2', LINEAR);
      // A fresh instance (e.g. another gateway task) reads the registration from the DB.
      const second = new URL(await createService().getOAuthUrl('user-3', LINEAR));

      expect(registrations).toHaveLength(1);
      expect(registrations[0]).toMatchObject({
        client_name: 'Collabute',
        redirect_uris: ['https://api.example.com/api/mcp-connectors/linear/oauth/callback'],
        token_endpoint_auth_method: 'none',
      });
      expect(second.searchParams.get('client_id')).toBe('dcr-client-1');
      const stored = drizzle.rows(remoteMcpClientRegistrations);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        provider: 'linear',
        issuer: 'https://mcp.linear.app',
        clientId: 'dcr-client-1',
      });
      expect(String(stored[0].registrationEncrypted)).toMatch(/^enc:/);
    });

    it('binds the desktop return target into the stored state hash', async () => {
      const { service, drizzle } = setup();
      const url = new URL(await service.getOAuthUrl('user-1', LINEAR, { returnTo: 'desktop' }));
      const state = url.searchParams.get('state')!;
      expect(state).toMatch(/\.desktop$/);
      expect(drizzle.rows(userMcpOAuthStates)[0].stateHash).toBe(sha256(state, 'hex'));
    });

    it('binds the desktop-dev return target into the stored state hash', async () => {
      const { service, drizzle } = setup();
      const url = new URL(await service.getOAuthUrl('user-1', LINEAR, { returnTo: 'desktop-dev' }));
      const state = url.searchParams.get('state')!;
      expect(state).toMatch(/\.desktop-dev$/);
      expect(drizzle.rows(userMcpOAuthStates)[0].stateHash).toBe(sha256(state, 'hex'));
    });
  });

  describe('getOAuthUrl (pre-registered confidential client)', () => {
    it('uses the configured client without dynamic registration', async () => {
      const { service, registrations, requests } = setup();

      const url = new URL(await service.getOAuthUrl('user-1', ACME_PREREGISTERED));

      expect(`${url.origin}${url.pathname}`).toBe('https://acme.test/oauth/authorize');
      expect(url.searchParams.get('client_id')).toBe('acme-client');
      expect(url.searchParams.get('scope')).toBe('acme:read acme:write');
      expect(url.searchParams.get('resource')).toBe('https://mcp.acme.test/mcp');
      expect(registrations).toHaveLength(0);
      expect(requests.some((r) => r.url.includes('/register'))).toBe(false);
    });

    it('refuses to start when the client config is missing', async () => {
      const { service } = setup({ acmeConfigured: false });
      await expect(service.getOAuthUrl('user-1', ACME_PREREGISTERED)).rejects.toBeInstanceOf(
        McpConnectorConfigurationError,
      );
      expect(service.getConfigurationError(ACME_PREREGISTERED)).toContain('ACME_MCP_CLIENT_ID');
    });

    it('authenticates the code exchange with client_secret_basic', async () => {
      const { service, requests, drizzle } = setup();
      const authorizeUrl = await service.getOAuthUrl('user-1', ACME_PREREGISTERED, {
        returnTo: 'desktop',
      });
      const state = new URL(authorizeUrl).searchParams.get('state')!;

      const redirect = await service.handleCallback(ACME_PREREGISTERED, { code: 'c', state });
      expect(redirect).toMatch(
        /^collabute:\/\/open\?integration=mcp_acme&status=pending&claim=[\w-]{43}$/,
      );
      await service.claim('user-1', ACME_PREREGISTERED, claimFrom(redirect));

      const tokenCall = requests.find((r) => r.url === 'https://acme.test/oauth/token')!;
      expect(tokenCall.headers.authorization).toBe(
        `Basic ${Buffer.from('acme-client:acme-secret').toString('base64')}`,
      );
      expect(new URLSearchParams(tokenCall.body).has('client_secret')).toBe(false);
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        provider: 'acme',
        accessTokenEncrypted: 'enc:acme-access',
        refreshTokenEncrypted: null,
        expiresAt: null,
      });
    });
  });

  describe('handleCallback', () => {
    async function startFlow(
      service: Awaited<ReturnType<typeof setup>>['service'],
      returnTo?: McpConnectorReturnTarget,
    ) {
      const url = new URL(await service.getOAuthUrl('user-1', LINEAR, { returnTo }));
      return {
        state: url.searchParams.get('state')!,
        challenge: url.searchParams.get('code_challenge')!,
      };
    }

    it('exchanges the code with the PKCE verifier and parks the tokens until claimed', async () => {
      const { service, drizzle, tokenRequests } = setup();
      const { state, challenge } = await startFlow(service, 'web');

      const redirect = await service.handleCallback(LINEAR, { code: 'auth-code', state });

      expect(redirect).toMatch(
        /^https:\/\/app\.example\.com\/app\/integrations\?provider=mcp_linear&status=pending&claim=[\w-]{43}$/,
      );
      const exchange = tokenRequests[0];
      expect(exchange.get('grant_type')).toBe('authorization_code');
      expect(exchange.get('code')).toBe('auth-code');
      expect(exchange.get('client_id')).toBe('dcr-client-1');
      expect(exchange.get('resource')).toBe('https://mcp.linear.app/mcp');
      expect(exchange.get('redirect_uri')).toBe(
        'https://api.example.com/api/mcp-connectors/linear/oauth/callback',
      );
      expect(sha256(exchange.get('code_verifier')!, 'base64url')).toBe(challenge);
      expect(drizzle.rows(userMcpOAuthStates)[0].consumedAt).toBeInstanceOf(Date);

      // Nothing usable yet: the grant waits for the claim.
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
      const [pending] = drizzle.rows(userMcpPendingConnections);
      expect(pending).toMatchObject({
        userId: 'user-1',
        provider: 'linear',
        claimCodeHash: sha256(claimFrom(redirect), 'hex'),
        accessTokenEncrypted: 'enc:linear-access-1',
        refreshTokenEncrypted: 'enc:linear-refresh-1',
      });
      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'not_connected',
      });
      expect(await service.getConnectedProviders('user-1')).toEqual([]);

      await service.claim('user-1', LINEAR, claimFrom(redirect));

      const [connection] = drizzle.rows(userMcpConnections);
      expect(connection).toMatchObject({
        userId: 'user-1',
        provider: 'linear',
        serverUrl: 'https://mcp.linear.app/mcp',
        accessTokenEncrypted: 'enc:linear-access-1',
        refreshTokenEncrypted: 'enc:linear-refresh-1',
        scopes: ['read', 'write'],
        status: 'connected',
      });
      expect(connection.expiresAt).toBeInstanceOf(Date);
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(0);
    });

    it('redirects desktop and mobile to their pending deep links', async () => {
      const { service } = setup();

      const desktop = await authorize(service, 'user-1', 'desktop');
      const mobile = await authorize(service, 'user-1', 'mobile');

      expect(desktop).toMatch(/^collabute:\/\/open\?integration=mcp_linear&status=pending&claim=/);
      expect(mobile).toMatch(
        /^collabute-mobile:\/\/integrations\/oauth-complete\?provider=mcp_linear&status=pending&claim=/,
      );
    });

    it('redirects desktop-dev to the collabute-dev:// scheme with a claimable code', async () => {
      const { service, drizzle } = setup();

      const redirect = await authorize(service, 'user-1', 'desktop-dev');

      expect(redirect).toMatch(
        /^collabute-dev:\/\/open\?integration=mcp_linear&status=pending&claim=[\w-]{43}$/,
      );
      await service.claim('user-1', LINEAR, claimFrom(redirect));
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({ provider: 'linear' });
    });

    it('returns desktop-dev errors to the collabute-dev:// scheme', async () => {
      const { service } = setup();
      const { state } = await startFlow(service, 'desktop-dev');

      const redirect = await service.handleCallback(LINEAR, { state, error: 'access_denied' });

      expect(redirect).toBe(
        'collabute-dev://open?integration=mcp_linear&status=error&error=access_denied',
      );
    });

    it('does not honor a desktop-dev marker on a state that failed lookup', async () => {
      const { service } = setup();

      const redirect = await service.handleCallback(LINEAR, {
        code: 'c',
        state: 'attacker.desktop-dev',
      });

      expect(redirect).toBe(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=error&error=expired_or_invalid_state',
      );
    });

    it('exchanges the code once when two callbacks race with the same state', async () => {
      const { service, tokenRequests, drizzle } = setup();
      const { state } = await startFlow(service, 'desktop');

      const redirects = await Promise.all([
        service.handleCallback(LINEAR, { code: 'auth-code', state }),
        service.handleCallback(LINEAR, { code: 'auth-code', state }),
      ]);

      expect(tokenRequests).toHaveLength(1);
      expect(redirects.filter((r) => r.includes('status=pending'))).toHaveLength(1);
      expect(redirects.filter((r) => r.includes('error=expired_or_invalid_state'))).toHaveLength(1);
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(1);
    });

    it('rejects a replayed state', async () => {
      const { service } = setup();
      const { state } = await startFlow(service, 'web');
      await service.handleCallback(LINEAR, { code: 'auth-code', state });

      const replay = await service.handleCallback(LINEAR, { code: 'auth-code', state });

      expect(replay).toBe(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=error&error=expired_or_invalid_state',
      );
    });

    it('rejects unknown, expired and other-provider states without exchanging', async () => {
      const { service, drizzle, tokenRequests } = setup();
      const { state } = await startFlow(service, 'mobile');

      const unknown = await service.handleCallback(LINEAR, {
        code: 'c',
        state: 'attacker.mobile',
      });
      expect(unknown).toContain('error=expired_or_invalid_state');
      // A failed lookup must not honor the mobile marker.
      expect(unknown).toMatch(/^https:\/\/app\.example\.com\//);

      const otherProvider = await service.handleCallback(ACME_PREREGISTERED, { code: 'c', state });
      expect(otherProvider).toContain('error=expired_or_invalid_state');

      drizzle.rows(userMcpOAuthStates)[0].expiresAt = new Date(Date.now() - 1000);
      const expired = await service.handleCallback(LINEAR, { code: 'c', state });
      expect(expired).toContain('error=expired_or_invalid_state');

      expect(tokenRequests).toHaveLength(0);
    });

    it('returns provider errors to the validated return target and consumes the state', async () => {
      const { service, drizzle } = setup();
      const { state } = await startFlow(service, 'mobile');

      const redirect = await service.handleCallback(LINEAR, { state, error: 'access_denied' });

      expect(redirect).toBe(
        'collabute-mobile://integrations/oauth-complete?provider=mcp_linear&status=error&error=access_denied',
      );
      expect(drizzle.rows(userMcpOAuthStates)[0].consumedAt).toBeInstanceOf(Date);
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
    });

    it('forgets a DCR registration the token endpoint rejects as invalid_client', async () => {
      const { service, drizzle } = setup({
        tokenHandler: () => jsonResponse({ error: 'invalid_client' }, 401),
      });
      const { state } = await startFlow(service, 'desktop');

      const redirect = await service.handleCallback(LINEAR, { code: 'c', state });

      expect(redirect).toBe(
        'collabute://open?integration=mcp_linear&status=error&error=oauth_exchange_failed',
      );
      expect(drizzle.rows(remoteMcpClientRegistrations)).toHaveLength(0);
    });

    it('keeps a newer DCR registration when an older client is rejected', async () => {
      const fixture = setup({
        tokenHandler: () => {
          // Another instance re-registered while this exchange was in flight.
          fixture.drizzle.rows(remoteMcpClientRegistrations)[0].clientId = 'dcr-client-2';
          return jsonResponse({ error: 'invalid_client' }, 401);
        },
      });
      const { state } = await startFlow(fixture.service, 'desktop');

      await fixture.service.handleCallback(LINEAR, { code: 'c', state });

      expect(fixture.drizzle.rows(remoteMcpClientRegistrations)).toEqual([
        expect.objectContaining({ clientId: 'dcr-client-2' }),
      ]);
    });

    it('fails cleanly on a token response that is not JSON and never logs the body', async () => {
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service, drizzle } = setup({
        tokenHandler: () => new Response('<html>secret-token-body</html>', { status: 200 }),
      });
      const { state } = await startFlow(service, 'desktop');

      const redirect = await service.handleCallback(LINEAR, { code: 'c', state });

      expect(redirect).toContain('error=oauth_exchange_failed');
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(0);
      const logged = errors.mock.calls.flat().join(' ');
      expect(logged).toContain('invalid_token_response');
      expect(logged).not.toContain('secret-token-body');
      errors.mockRestore();
    });

    it('never puts an error response body in the error or logs', async () => {
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { service } = setup({
        tokenHandler: () =>
          jsonResponse({ error: 'invalid_request', error_description: 'leaked-secret' }, 400),
      });
      const { state } = await startFlow(service, 'desktop');

      await service.handleCallback(LINEAR, { code: 'c', state });

      const logged = errors.mock.calls.flat().join(' ');
      expect(logged).toContain('(400: invalid_request)');
      expect(logged).not.toContain('leaked-secret');
      errors.mockRestore();
    });
  });

  describe('claim', () => {
    it('activates the grant for the user who started the connect', async () => {
      const { service, drizzle } = setup();
      const listener = jest.fn();
      service.onConnectionChanged(listener);
      const redirect = await authorize(service, 'user-1');

      const status = await service.claim('user-1', LINEAR, claimFrom(redirect));

      expect(status).toMatchObject({ provider: 'linear', connected: true, status: 'connected' });
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({ userId: 'user-1' });
      expect(listener).toHaveBeenCalledWith('user-1', 'linear');
      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access-1');
    });

    it('refuses a claim by anyone but the state owner and revokes the grant', async () => {
      const { service, drizzle, revocations } = setup();
      // The attacker starts a connect and sends the authorize link to the victim;
      // the victim's Linear grant comes back for the attacker's state.
      const redirect = await authorize(service, 'attacker');

      // The victim's signed-in app claims it.
      const error = await service
        .claim('victim', LINEAR, claimFrom(redirect))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(McpConnectorClaimError);
      expect(error).toMatchObject({ reason: 'forbidden' });
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(0);
      expect(revocations.map((body) => body.get('token'))).toEqual([
        'linear-refresh-1',
        'linear-access-1',
      ]);
      // The code is single-use: the attacker can't claim it afterwards either.
      await expect(service.claim('attacker', LINEAR, claimFrom(redirect))).rejects.toMatchObject({
        reason: 'invalid',
      });
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
    });

    it('rejects an expired claim, deletes it and revokes the grant', async () => {
      const { service, drizzle, revocations } = setup();
      const redirect = await authorize(service, 'user-1');
      drizzle.rows(userMcpPendingConnections)[0].expiresAt = new Date(Date.now() - 1000);

      await expect(service.claim('user-1', LINEAR, claimFrom(redirect))).rejects.toMatchObject({
        reason: 'expired',
      });
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(0);
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
      expect(revocations).toHaveLength(2);
    });

    it('rejects unknown codes and codes for another provider', async () => {
      const { service, drizzle } = setup();
      const redirect = await authorize(service, 'user-1');

      await expect(service.claim('user-1', LINEAR, 'made-up')).rejects.toMatchObject({
        reason: 'invalid',
      });
      await expect(
        service.claim('user-1', ACME_PREREGISTERED, claimFrom(redirect)),
      ).rejects.toMatchObject({ reason: 'invalid' });
      expect(drizzle.rows(userMcpPendingConnections)).toHaveLength(1);
    });

    it('leaves an active connection alone until the new grant is claimed', async () => {
      const { service, drizzle, seedLinearConnection } = setup();
      seedLinearConnection('user-1');

      const redirect = await authorize(service, 'user-1');

      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:linear-access',
      });
      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access');

      await service.claim('user-1', LINEAR, claimFrom(redirect));

      expect(drizzle.rows(userMcpConnections)).toHaveLength(1);
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:linear-access-1',
      });
      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access-1');
    });

    it('revokes the replaced grant on claim, but not tokens the new grant reuses', async () => {
      const { service, drizzle, revocations, seedLinearConnection } = setup();
      seedLinearConnection('user-1', { refreshLockUntil: new Date(Date.now() + 45_000) });

      const redirect = await authorize(service, 'user-1');
      await service.claim('user-1', LINEAR, claimFrom(redirect));

      expect(revocations.map((body) => [body.get('token'), body.get('token_type_hint')])).toEqual([
        ['linear-refresh', 'refresh_token'],
        ['linear-access', 'access_token'],
      ]);
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:linear-access-1',
        refreshLockUntil: null,
      });

      // Claiming a grant whose tokens equal the stored ones revokes nothing.
      revocations.splice(0);
      drizzle.rows(userMcpPendingConnections).push({
        ...drizzle.rows(userMcpConnections)[0],
        claimCodeHash: sha256('same-claim', 'hex'),
        tokenExpiresAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await service.claim('user-1', LINEAR, 'same-claim');
      expect(revocations).toHaveLength(0);
    });

    it('revokes the grant a concurrent first-time claim overwrote', async () => {
      const { service, drizzle, revocations } = setup();
      const first = await authorize(service, 'user-1');
      const second = await authorize(service, 'user-1');

      await Promise.all([
        service.claim('user-1', LINEAR, claimFrom(first)),
        service.claim('user-1', LINEAR, claimFrom(second)),
      ]);

      // Claims for the same (user, provider) are serialized, so the later one
      // sees the earlier one's row even though neither found a row up front.
      expect(drizzle.executed()).toEqual([
        'SELECT pg_advisory_xact_lock(hashtext(mcp_connector_claim:user-1:linear))',
        'SELECT pg_advisory_xact_lock(hashtext(mcp_connector_claim:user-1:linear))',
      ]);
      expect(drizzle.rows(userMcpConnections)).toHaveLength(1);
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:linear-access-2',
      });
      expect(revocations.map((body) => body.get('token'))).toEqual([
        'linear-refresh-1',
        'linear-access-1',
      ]);
    });
  });

  describe('cleanup', () => {
    it('sweeps in bounded batches and leaves the rest for the next run', async () => {
      const { service, drizzle } = setup();
      const expiredState = (index: number) => ({
        id: `state-${index}`,
        userId: 'user-1',
        provider: 'linear',
        expiresAt: new Date(Date.now() - 1000),
        consumedAt: null,
      });
      drizzle
        .rows(userMcpOAuthStates)
        .push(...Array.from({ length: 1_050 }, (_value, index) => expiredState(index)));

      // At most 10 batches of 100 per run.
      await expect(service.sweepExpired()).resolves.toEqual({ states: 1_000, pendingGrants: 0 });
      expect(drizzle.rows(userMcpOAuthStates)).toHaveLength(50);
      await expect(service.sweepExpired()).resolves.toEqual({ states: 50, pendingGrants: 0 });
      expect(drizzle.rows(userMcpOAuthStates)).toHaveLength(0);
    });

    it("drops the user's expired states and pending grants on a new connect", async () => {
      const { service, drizzle, revocations } = setup();
      await authorize(service, 'user-1');
      await authorize(service, 'user-2');
      for (const row of drizzle.rows(userMcpOAuthStates)) {
        row.expiresAt = new Date(Date.now() - 1000);
      }
      for (const row of drizzle.rows(userMcpPendingConnections)) {
        row.expiresAt = new Date(Date.now() - 1000);
      }

      await service.getOAuthUrl('user-1', LINEAR);

      expect(drizzle.rows(userMcpOAuthStates).map((row) => row.userId)).toEqual([
        'user-2',
        'user-1',
      ]);
      expect(drizzle.rows(userMcpPendingConnections).map((row) => row.userId)).toEqual(['user-2']);
      expect(revocations.map((body) => body.get('token'))).toEqual([
        'linear-refresh-1',
        'linear-access-1',
      ]);
    });

    it('sweeps every user: revokes expired pending grants, drops expired and consumed states', async () => {
      const { service, drizzle, revocations } = setup();
      const first = await authorize(service, 'user-1'); // state consumed, grant pending
      await authorize(service, 'user-2');
      await service.getOAuthUrl('user-3', LINEAR); // state live and unconsumed
      for (const row of drizzle.rows(userMcpPendingConnections)) {
        if (row.userId === 'user-2') row.expiresAt = new Date(Date.now() - 1000);
      }

      await expect(service.sweepExpired()).resolves.toEqual({ states: 2, pendingGrants: 1 });

      expect(drizzle.rows(userMcpOAuthStates).map((row) => row.userId)).toEqual(['user-3']);
      expect(drizzle.rows(userMcpPendingConnections).map((row) => row.userId)).toEqual(['user-1']);
      expect(revocations.map((body) => body.get('token'))).toEqual([
        'linear-refresh-2',
        'linear-access-2',
      ]);
      // The unexpired grant is still claimable.
      await expect(service.claim('user-1', LINEAR, claimFrom(first))).resolves.toMatchObject({
        connected: true,
      });
    });
  });

  describe('getAccessToken', () => {
    it('returns the stored token while it is fresh', async () => {
      const { service, seedLinearConnection, tokenRequests } = setup();
      seedLinearConnection('user-1');

      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access');
      expect(tokenRequests).toHaveLength(0);
    });

    it('refreshes before expiry and stores the rotated tokens', async () => {
      const { service, seedLinearConnection, tokenRequests, drizzle } = setup();
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() + 30_000) });

      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access-1');

      expect(tokenRequests).toHaveLength(1);
      expect(tokenRequests[0].get('grant_type')).toBe('refresh_token');
      expect(tokenRequests[0].get('refresh_token')).toBe('linear-refresh');
      expect(tokenRequests[0].get('client_id')).toBe('dcr-client-1');
      expect(tokenRequests[0].get('resource')).toBe('https://mcp.linear.app/mcp');
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:linear-access-1',
        refreshTokenEncrypted: 'enc:linear-refresh-1',
      });
    });

    it('runs one refresh for concurrent callers', async () => {
      const { service, seedLinearConnection, tokenRequests } = setup();
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      const tokens = await Promise.all([
        service.getAccessToken('user-1', LINEAR),
        service.getAccessToken('user-1', LINEAR),
      ]);

      expect(tokens).toEqual(['linear-access-1', 'linear-access-1']);
      expect(tokenRequests).toHaveLength(1);
    });

    it('runs one refresh across gateway instances and reuses the rotated token', async () => {
      const { createService, seedLinearConnection, tokenRequests, drizzle } = setup();
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });
      const [first, second] = [createService(), createService()];

      const tokens = await Promise.all([
        first.getAccessToken('user-1', LINEAR),
        second.getAccessToken('user-1', LINEAR),
      ]);

      expect(tokens).toEqual(['linear-access-1', 'linear-access-1']);
      expect(tokenRequests).toHaveLength(1);
      // The lease replaces a row lock: no transaction is held over the token call.
      expect(drizzle.transactionCount()).toBe(0);
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        refreshTokenEncrypted: 'enc:linear-refresh-1',
        refreshLockUntil: null,
      });
    });

    it('waits for a refresh another instance holds the lease for and uses its token', async () => {
      const { service, seedLinearConnection, tokenRequests, drizzle } = setup();
      seedLinearConnection('user-1', {
        expiresAt: new Date(Date.now() - 1000),
        refreshLockUntil: new Date(Date.now() + 45_000),
      });
      // The other instance finishes a little later.
      setTimeout(() => {
        Object.assign(drizzle.rows(userMcpConnections)[0], {
          accessTokenEncrypted: 'enc:other-instance-access',
          expiresAt: new Date(Date.now() + 3_600_000),
          revision: 'rev-other-instance',
          refreshLockUntil: null,
        });
      }, 300);

      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('other-instance-access');
      expect(tokenRequests).toHaveLength(0);
    });

    it('takes over a lease that lapsed (its holder died)', async () => {
      const { service, seedLinearConnection, tokenRequests, drizzle } = setup();
      seedLinearConnection('user-1', {
        expiresAt: new Date(Date.now() - 1000),
        refreshLockUntil: new Date(Date.now() - 1000),
      });

      await expect(service.getAccessToken('user-1', LINEAR)).resolves.toBe('linear-access-1');
      expect(tokenRequests).toHaveLength(1);
      expect(drizzle.rows(userMcpConnections)[0].refreshLockUntil).toBeNull();
    });

    describe('with fake timers', () => {
      beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] }));
      afterEach(() => jest.useRealTimers());

      it('gives up with a retryable error when another instance keeps the lease', async () => {
        const { service, seedLinearConnection, tokenRequests } = setup();
        seedLinearConnection('user-1', {
          expiresAt: new Date(Date.now() - 1000),
          refreshLockUntil: new Date(Date.now() + 45_000),
        });

        const result = service.getAccessToken('user-1', LINEAR);
        const assertion = expect(result).rejects.toBeInstanceOf(McpConnectorUnavailableError);
        await jest.advanceTimersByTimeAsync(10_500);
        await assertion;
        expect(tokenRequests).toHaveLength(0);
      });

      it('bounds a refresh at 10s even when the HTTP timeout is longer, and frees the lease', async () => {
        const { service, seedLinearConnection, drizzle } = setup({
          configOverrides: { MCP_CONNECTORS_HTTP_TIMEOUT_MS: 30_000 },
          // Never answers; only the abort signal ends it.
          tokenHandler: (request) =>
            new Promise((_resolve, reject) =>
              request.signal?.addEventListener('abort', () => reject(request.signal!.reason)),
            ),
        });
        seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

        let settled = false;
        const result = service.getAccessToken('user-1', LINEAR).finally(() => {
          settled = true;
        });
        const assertion = expect(result).rejects.toBeInstanceOf(McpConnectorUnavailableError);
        await jest.advanceTimersByTimeAsync(9_900);
        expect(settled).toBe(false);
        await jest.advanceTimersByTimeAsync(200);
        await assertion;
        expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
          accessTokenEncrypted: 'enc:linear-access',
          refreshLockUntil: null,
        });
      });
    });

    it('revokes tokens a refresh got when the grant was disconnected meanwhile', async () => {
      const fixture = setup({
        tokenHandler: () => {
          // A disconnect lands while the refresh is in flight.
          fixture.drizzle.rows(userMcpConnections).splice(0);
          return jsonResponse({ access_token: 'orphan-access', refresh_token: 'orphan-refresh' });
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'not_connected',
      });
      expect(fixture.revocations.map((body) => body.get('token'))).toEqual([
        'orphan-refresh',
        'orphan-access',
      ]);
    });

    it('never lets a refresh of an older grant overwrite a newer reconnect', async () => {
      const fixture = setup({
        tokenHandler: () => {
          // A reconnect (a claim) lands while the refresh is in flight.
          Object.assign(fixture.drizzle.rows(userMcpConnections)[0], {
            accessTokenEncrypted: 'enc:reconnected-access',
            refreshTokenEncrypted: 'enc:reconnected-refresh',
            expiresAt: new Date(Date.now() + 3_600_000),
            revision: 'rev-reconnected',
            refreshLockUntil: null,
            connectedAt: new Date(Date.now() + 1_000),
          });
          return jsonResponse({ access_token: 'stale-access', refresh_token: 'stale-refresh' });
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).resolves.toBe(
        'reconnected-access',
      );
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:reconnected-access',
        refreshTokenEncrypted: 'enc:reconnected-refresh',
        status: 'connected',
      });
      // The tokens the stale refresh got were never stored: revoked.
      expect(fixture.revocations.map((body) => body.get('token'))).toEqual([
        'stale-refresh',
        'stale-access',
      ]);
    });

    it('keeps the grant when its lease lapsed and another instance refreshed it', async () => {
      const fixture = setup({
        tokenHandler: () => {
          // Our lease ran out; another instance refreshed the same grant and
          // stored its tokens. connectedAt is unchanged: no reconnect.
          Object.assign(fixture.drizzle.rows(userMcpConnections)[0], {
            accessTokenEncrypted: 'enc:other-instance-access',
            refreshTokenEncrypted: 'enc:other-instance-refresh',
            expiresAt: new Date(Date.now() + 3_600_000),
            revision: 'rev-other-instance',
            refreshLockUntil: null,
          });
          return jsonResponse({ access_token: 'late-access', refresh_token: 'late-refresh' });
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).resolves.toBe(
        'other-instance-access',
      );
      // Revoking the late tokens could revoke the grant both instances share.
      expect(fixture.revocations).toHaveLength(0);
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:other-instance-access',
        refreshTokenEncrypted: 'enc:other-instance-refresh',
        status: 'connected',
      });
    });

    it('stores fresh tokens after its lease lapsed, keeping the lease another instance took', async () => {
      const newerLease = new Date(Date.now() + 25_000);
      const fixture = setup({
        tokenHandler: () => {
          // Our lease ran out and another instance took it; it hasn't written yet.
          fixture.drizzle.rows(userMcpConnections)[0].refreshLockUntil = newerLease;
          return jsonResponse({ access_token: 'late-access', refresh_token: 'late-refresh' });
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).resolves.toBe('late-access');
      expect(fixture.revocations).toHaveLength(0);
      // The revision is unchanged, so the tokens are stored: with rotating refresh
      // tokens the old one is spent, and dropping the new one would force a reconnect.
      // The other instance's lease stays; its own write now fails its revision guard.
      const row = fixture.drizzle.rows(userMcpConnections)[0];
      expect(row).toMatchObject({
        accessTokenEncrypted: 'enc:late-access',
        refreshTokenEncrypted: 'enc:late-refresh',
        status: 'connected',
        refreshLockUntil: newerLease,
      });
      expect(row.revision).not.toBe('rev-user-1');
    });

    it('clears its own lease when it stores fresh tokens', async () => {
      const fixture = setup({
        tokenHandler: () =>
          jsonResponse({ access_token: 'fresh-access', refresh_token: 'fresh-refresh' }),
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).resolves.toBe('fresh-access');
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        accessTokenEncrypted: 'enc:fresh-access',
        refreshTokenEncrypted: 'enc:fresh-refresh',
        refreshLockUntil: null,
      });
    });

    it('retries on invalid_grant while another instance holds a newer lease on the same grant', async () => {
      const newerLease = new Date(Date.now() + 25_000);
      const fixture = setup({
        tokenHandler: () => {
          fixture.drizzle.rows(userMcpConnections)[0].refreshLockUntil = newerLease;
          return jsonResponse({ error: 'invalid_grant' }, 400);
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      // The other instance may have spent the refresh token we sent; it decides.
      await expect(fixture.service.getAccessToken('user-1', LINEAR)).rejects.toBeInstanceOf(
        McpConnectorUnavailableError,
      );
      // This one neither marks the row nor drops the lease.
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'connected',
        revision: 'rev-user-1',
        refreshLockUntil: newerLease,
      });
    });

    it('needs a reconnect on invalid_grant when its own lease lapsed and no one took it', async () => {
      const fixture = setup({
        tokenHandler: () => jsonResponse({ error: 'invalid_grant' }, 400),
      });
      fixture.seedLinearConnection('user-1', {
        expiresAt: new Date(Date.now() - 1000),
        refreshLockUntil: new Date(Date.now() - 1000),
      });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'reconnect_required',
      });
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'error',
        lastError: 'invalid_grant',
        refreshLockUntil: null,
      });
    });

    it('re-reads before marking reconnect on invalid_grant', async () => {
      const fixture = setup({
        tokenHandler: () => {
          Object.assign(fixture.drizzle.rows(userMcpConnections)[0], {
            accessTokenEncrypted: 'enc:reconnected-access',
            expiresAt: new Date(Date.now() + 3_600_000),
            revision: 'rev-reconnected',
          });
          return jsonResponse({ error: 'invalid_grant' }, 400);
        },
      });
      fixture.seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(fixture.service.getAccessToken('user-1', LINEAR)).resolves.toBe(
        'reconnected-access',
      );
      expect(fixture.drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'connected',
        lastError: null,
      });
    });

    it.each([
      ['a timeout (408)', () => new Response('slow', { status: 408 })],
      ['rate limiting (429)', () => jsonResponse({ error: 'slow_down' }, 429)],
      ['a server error (503)', () => new Response('down', { status: 503 })],
      [
        'a server error with invalid_grant (500)',
        () => jsonResponse({ error: 'invalid_grant' }, 500),
      ],
      [
        'another OAuth error (400 invalid_request)',
        () => jsonResponse({ error: 'invalid_request' }, 400),
      ],
      [
        'a network error',
        () => {
          throw new TypeError('fetch failed');
        },
      ],
    ])('treats %s on refresh as transient and keeps the connection', async (_label, handler) => {
      const { service, seedLinearConnection, drizzle } = setup({ tokenHandler: handler });
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toBeInstanceOf(
        McpConnectorUnavailableError,
      );
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'connected',
        lastError: null,
        accessTokenEncrypted: 'enc:linear-access',
        refreshTokenEncrypted: 'enc:linear-refresh',
        refreshLockUntil: null,
      });
    });

    it('marks reconnect on invalid_client and forgets only that registration', async () => {
      const { service, seedLinearConnection, drizzle } = setup({
        tokenHandler: () => jsonResponse({ error: 'invalid_client' }, 401),
      });
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });
      const redirectUri = 'https://api.example.com/api/mcp-connectors/linear/oauth/callback';
      drizzle.rows(remoteMcpClientRegistrations).push(
        {
          provider: 'linear',
          issuer: 'https://mcp.linear.app',
          redirectUri,
          clientId: 'dcr-client-1',
        },
        {
          provider: 'linear',
          issuer: 'https://mcp.linear.app',
          redirectUri: 'x',
          clientId: 'other',
        },
      );

      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'reconnect_required',
      });
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'error',
        lastError: 'invalid_client',
        refreshLockUntil: null,
      });
      expect(drizzle.transactionCount()).toBe(0);
      expect(drizzle.rows(remoteMcpClientRegistrations).map((row) => row.clientId)).toEqual([
        'other',
      ]);
    });

    it('marks the connection for reconnect when the refresh grant is rejected', async () => {
      const { service, seedLinearConnection, drizzle } = setup({
        tokenHandler: () => jsonResponse({ error: 'invalid_grant' }, 400),
      });
      seedLinearConnection('user-1', { expiresAt: new Date(Date.now() - 1000) });

      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'reconnect_required',
      });
      expect(drizzle.rows(userMcpConnections)[0]).toMatchObject({
        status: 'error',
        lastError: 'invalid_grant',
      });
      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toBeInstanceOf(
        McpConnectorNotConnectedError,
      );
    });

    it('throws not_connected when the user has no connection', async () => {
      const { service } = setup();
      await expect(service.getAccessToken('user-1', LINEAR)).rejects.toMatchObject({
        reason: 'not_connected',
      });
    });
  });

  describe('disconnect and status', () => {
    it('revokes refresh and access tokens, deletes the row and notifies listeners', async () => {
      const { service, seedLinearConnection, revocations, drizzle } = setup();
      seedLinearConnection('user-1');
      seedLinearConnection('user-2');
      const listener = jest.fn();
      service.onConnectionChanged(listener);

      await service.disconnect('user-1', LINEAR);

      expect(revocations.map((body) => [body.get('token'), body.get('token_type_hint')])).toEqual([
        ['linear-refresh', 'refresh_token'],
        ['linear-access', 'access_token'],
      ]);
      expect(drizzle.rows(userMcpConnections).map((row) => row.userId)).toEqual(['user-2']);
      expect(listener).toHaveBeenCalledWith('user-1', 'linear');
    });

    it('also revokes tokens a racing refresh wrote just before the delete', async () => {
      const { service, seedLinearConnection, revocations, drizzle } = setup();
      seedLinearConnection('user-1');
      const db = drizzle.db as unknown as { delete: (table: unknown) => unknown };
      const realDelete = db.delete;
      db.delete = (table: unknown) => {
        if (table === userMcpConnections) {
          // A refresh commits between the read and the delete.
          Object.assign(drizzle.rows(userMcpConnections)[0], {
            accessTokenEncrypted: 'enc:raced-access',
            refreshTokenEncrypted: 'enc:raced-refresh',
          });
        }
        return realDelete(table);
      };

      await service.disconnect('user-1', LINEAR);

      expect(revocations.map((body) => body.get('token'))).toEqual([
        'linear-refresh',
        'linear-access',
        'raced-refresh',
        'raced-access',
      ]);
      expect(drizzle.rows(userMcpConnections)).toHaveLength(0);
    });

    it('still deletes the connection when revocation fails', async () => {
      const fixture = setup();
      fixture.seedLinearConnection('user-1');
      const failing = jest.fn(async () => new Response('boom', { status: 500 }));
      global.fetch = failing as unknown as typeof fetch;

      await fixture.service.disconnect('user-1', LINEAR);

      expect(failing).toHaveBeenCalled();
      expect(fixture.drizzle.rows(userMcpConnections)).toHaveLength(0);
    });

    it('reports every provider with the user status', async () => {
      const { service, seedLinearConnection } = setup({ acmeConfigured: false });
      seedLinearConnection('user-1', { accountLabel: 'ada@example.com' });

      const statuses = await service.getStatuses('user-1');

      expect(statuses).toEqual([
        expect.objectContaining({
          provider: 'linear',
          connected: true,
          status: 'connected',
          available: true,
          accountLabel: 'ada@example.com',
        }),
        expect.objectContaining({
          provider: 'acme',
          connected: false,
          status: 'disconnected',
          available: false,
        }),
      ]);
    });
  });
});
