import { createHash } from 'crypto';
import {
  remoteMcpClientRegistrations,
  userMcpConnections,
  userMcpOAuthStates,
} from '@/database/schema';
import { jsonResponse } from '../../../test/mocks/fake-remote-mcp';
import {
  ACME_PREREGISTERED,
  createConnectorFixture,
  LINEAR,
} from '../../../test/mocks/mcp-connectors-fixture';
import {
  McpConnectorConfigurationError,
  McpConnectorNotConnectedError,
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
      expect(url.searchParams.has('scope')).toBe(false);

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

      expect(redirect).toBe('collabute://open?integration=mcp_acme&status=success');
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
      returnTo?: 'web' | 'mobile' | 'desktop',
    ) {
      const url = new URL(await service.getOAuthUrl('user-1', LINEAR, { returnTo }));
      return {
        state: url.searchParams.get('state')!,
        challenge: url.searchParams.get('code_challenge')!,
      };
    }

    it('exchanges the code with the PKCE verifier and stores encrypted tokens', async () => {
      const { service, drizzle, tokenRequests } = setup();
      const { state, challenge } = await startFlow(service, 'web');

      const redirect = await service.handleCallback(LINEAR, { code: 'auth-code', state });

      expect(redirect).toBe(
        'https://app.example.com/app/integrations?provider=mcp_linear&status=success',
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
      expect(drizzle.rows(userMcpOAuthStates)[0].consumedAt).toBeInstanceOf(Date);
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
