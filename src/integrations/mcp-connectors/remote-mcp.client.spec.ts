import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFakeFetch, fakeMcpServer, jsonResponse } from '../../../test/mocks/fake-remote-mcp';
import { McpConnectorConfigurationError } from './mcp-connectors.types';
import {
  assertSafeUrl,
  callRemoteTool,
  DEFAULT_MAX_RESPONSE_BYTES,
  discoverAuthorization,
  listRemoteTools,
  remoteFetch,
  RemoteMcpHttpError,
  RemoteMcpResponseTooLargeError,
  RemoteMcpTimeoutError,
  type RemoteMcpNetworkPolicy,
} from './remote-mcp.client';

const PUBLIC_ADDRESS = '93.184.216.34';

function policy(overrides: Partial<RemoteMcpNetworkPolicy> = {}): RemoteMcpNetworkPolicy {
  return {
    timeoutMs: 1_000,
    allowLoopback: false,
    resolveHost: async () => [PUBLIC_ADDRESS],
    ...overrides,
  };
}

const AS_METADATA = {
  issuer: 'https://auth.vendor.test',
  authorization_endpoint: 'https://auth.vendor.test/authorize',
  token_endpoint: 'https://auth.vendor.test/token',
  registration_endpoint: 'https://auth.vendor.test/register',
};

describe('remote MCP client', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('discoverAuthorization', () => {
    it('falls back to path-aware protected-resource metadata when the 401 has no challenge', async () => {
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/v1/mcp': () => new Response('unauthorized', { status: 401 }),
        'https://vendor.test/.well-known/oauth-protected-resource/v1/mcp': () =>
          jsonResponse({
            resource: 'https://vendor.test/v1/mcp',
            authorization_servers: ['https://auth.vendor.test'],
          }),
        'https://auth.vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse(AS_METADATA),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const discovered = await discoverAuthorization(
        'https://vendor.test/v1/mcp',
        'https://auth.vendor.test',
        policy(),
      );

      expect(discovered).toMatchObject({
        resource: 'https://vendor.test/v1/mcp',
        issuer: 'https://auth.vendor.test',
        authorizationEndpoint: 'https://auth.vendor.test/authorize',
        tokenEndpoint: 'https://auth.vendor.test/token',
        registrationEndpoint: 'https://auth.vendor.test/register',
      });
      expect(requests.map((r) => r.url)).not.toContain(
        'https://vendor.test/.well-known/oauth-protected-resource',
      );
    });

    it('tries OIDC discovery for issuers with a path', async () => {
      const { fetchMock } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource': () =>
          jsonResponse({ authorization_servers: ['https://auth.vendor.test/tenant'] }),
        'https://auth.vendor.test/tenant/.well-known/openid-configuration': () =>
          jsonResponse({ ...AS_METADATA, issuer: 'https://auth.vendor.test/tenant' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const discovered = await discoverAuthorization(
        'https://vendor.test/mcp',
        'https://auth.vendor.test/tenant',
        policy(),
      );

      expect(discovered.issuer).toBe('https://auth.vendor.test/tenant');
      // No resource advertised: the server URL is the resource.
      expect(discovered.resource).toBe('https://vendor.test/mcp');
    });

    it('treats the server origin as the authorization server when no resource metadata exists', async () => {
      const { fetchMock } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({ ...AS_METADATA, issuer: 'https://vendor.test' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://vendor.test', policy()),
      ).resolves.toMatchObject({ issuer: 'https://vendor.test' });
    });

    it('rejects plain-http endpoints and missing metadata', async () => {
      const insecure = createFakeFetch({
        'https://vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({
            ...AS_METADATA,
            issuer: 'https://vendor.test',
            token_endpoint: 'http://auth.vendor.test/token',
          }),
      });
      global.fetch = insecure.fetchMock as unknown as typeof fetch;
      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://vendor.test', policy()),
      ).rejects.toThrow(/must use https/);

      global.fetch = createFakeFetch({}).fetchMock as unknown as typeof fetch;
      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://vendor.test', policy()),
      ).rejects.toThrow(/No OAuth authorization server metadata/);
    });
  });

  describe('Streamable HTTP', () => {
    it('initializes a session, sends initialized, and parses SSE tools/list responses', async () => {
      const server = fakeMcpServer({
        tools: [{ name: 'list_issues' }],
        acceptedTokens: () => ['token'],
        sse: true,
      });
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/mcp': server.handler,
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const tools = await listRemoteTools({
        serverUrl: 'https://vendor.test/mcp',
        accessToken: 'token',
        policy: policy(),
      });

      expect(tools).toEqual([{ name: 'list_issues' }]);
      expect(server.rpcLog.map((entry) => entry.method)).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
      ]);
      expect(requests[2].headers['mcp-session-id']).toBe('session-1');
    });

    it('surfaces 401s as RemoteMcpHttpError and passes tools/call results through', async () => {
      const server = fakeMcpServer({
        tools: [],
        acceptedTokens: () => ['token'],
        callResult: (name, args) => ({
          content: [{ type: 'text', text: JSON.stringify({ name, args }) }],
          structuredContent: { ok: true },
          isError: false,
        }),
      });
      global.fetch = createFakeFetch({ 'https://vendor.test/mcp': server.handler })
        .fetchMock as unknown as typeof fetch;

      await expect(
        callRemoteTool(
          { serverUrl: 'https://vendor.test/mcp', accessToken: 'bad', policy: policy() },
          'x',
          {},
        ),
      ).rejects.toMatchObject({ status: 401, constructor: RemoteMcpHttpError });

      await expect(
        callRemoteTool(
          { serverUrl: 'https://vendor.test/mcp', accessToken: 'token', policy: policy() },
          'create_issue',
          { title: 'Hi' },
        ),
      ).resolves.toEqual({
        content: [{ type: 'text', text: '{"name":"create_issue","args":{"title":"Hi"}}' }],
        structuredContent: { ok: true },
        isError: false,
      });
    });
  });

  describe('outbound URL rules', () => {
    it('allows public https hosts', async () => {
      await expect(
        assertSafeUrl('https://vendor.test/mcp', 'url', policy()),
      ).resolves.toBeInstanceOf(URL);
    });

    it('requires https outside of loopback', async () => {
      await expect(assertSafeUrl('http://vendor.test/mcp', 'url', policy())).rejects.toThrow(
        /must use https/,
      );
      await expect(
        assertSafeUrl('http://vendor.test/mcp', 'url', policy({ allowLoopback: true })),
      ).rejects.toThrow(/must use https/);
    });

    it('allows http://localhost only when loopback is allowed (not in production)', async () => {
      const resolveHost = async () => ['127.0.0.1'];
      await expect(
        assertSafeUrl('http://localhost:4000/mcp', 'url', policy({ resolveHost })),
      ).rejects.toThrow(/localhost/);
      await expect(
        assertSafeUrl('http://127.0.0.1:4000/mcp', 'url', policy({ resolveHost })),
      ).rejects.toThrow(/localhost/);
      await expect(
        assertSafeUrl(
          'http://localhost:4000/mcp',
          'url',
          policy({ resolveHost, allowLoopback: true }),
        ),
      ).resolves.toBeInstanceOf(URL);
    });

    it.each([
      ['private 10/8', '10.0.0.5'],
      ['private 172.16/12', '172.20.1.1'],
      ['private 192.168/16', '192.168.1.1'],
      ['link-local metadata', '169.254.169.254'],
      ['loopback', '127.0.0.1'],
      ['IPv6 loopback', '::1'],
      ['IPv6 unique local', 'fd00::1'],
      ['IPv6 link-local', 'fe80::1'],
      ['IPv4-mapped IPv6 private', '::ffff:10.0.0.1'],
      ['IPv4-compatible IPv6 (::/96)', '::a9fe:a9fe'],
      ['IPv4-translated IPv6 (::ffff:0:0:0/96)', '::ffff:0:a9fe:a9fe'],
      ['6to4 (2002::/16)', '2002:a9fe:a9fe::1'],
      ['IPv6 site-local (fec0::/10)', 'fec0::1'],
      ['unspecified', '0.0.0.0'],
    ])('rejects hosts that resolve to a %s address', async (_label, address) => {
      await expect(
        assertSafeUrl(
          'https://vendor.test/mcp',
          'url',
          policy({ resolveHost: async () => [address] }),
        ),
      ).rejects.toThrow(/private or internal address/);
    });

    it('still allows IPv6 loopback when loopback is allowed, despite ::/96', async () => {
      await expect(
        assertSafeUrl(
          'http://[::1]:4000/mcp',
          'url',
          policy({ allowLoopback: true, resolveHost: async () => ['::1'] }),
        ),
      ).resolves.toBeInstanceOf(URL);
    });

    it('rejects when any resolved address is internal, and IP literals without DNS', async () => {
      await expect(
        assertSafeUrl(
          'https://vendor.test/mcp',
          'url',
          policy({ resolveHost: async () => [PUBLIC_ADDRESS, '10.1.2.3'] }),
        ),
      ).rejects.toThrow(/private or internal address/);
      const resolveHost = jest.fn(async () => [PUBLIC_ADDRESS]);
      await expect(
        assertSafeUrl('https://169.254.169.254/latest', 'url', policy({ resolveHost })),
      ).rejects.toThrow(/private or internal address/);
      expect(resolveHost).not.toHaveBeenCalled();
    });

    it('rejects unresolvable hosts and URLs with credentials', async () => {
      await expect(
        assertSafeUrl(
          'https://nowhere.test/mcp',
          'url',
          policy({
            resolveHost: async () => {
              throw new Error('ENOTFOUND');
            },
          }),
        ),
      ).rejects.toThrow(/could not be resolved/);
      await expect(assertSafeUrl('https://user:pw@vendor.test/', 'url', policy())).rejects.toThrow(
        /credentials/,
      );
    });

    it('never fetches a URL that resolves internally', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        listRemoteTools({
          serverUrl: 'https://vendor.test/mcp',
          accessToken: 'token',
          policy: policy({ resolveHost: async () => ['10.0.0.1'] }),
        }),
      ).rejects.toThrow(/private or internal address/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends credentialed requests with redirect: manual and does not follow them', async () => {
      const fetchMock = jest.fn(
        async () =>
          new Response(null, { status: 307, headers: { Location: 'https://elsewhere.test/mcp' } }),
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        callRemoteTool(
          { serverUrl: 'https://vendor.test/mcp', accessToken: 'token', policy: policy() },
          'x',
          {},
        ),
      ).rejects.toMatchObject({ status: 307 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]).toEqual([
        'https://vendor.test/mcp',
        expect.objectContaining({ redirect: 'manual' }),
      ]);
    });
  });

  describe('bounded reads', () => {
    let server: Server | undefined;
    afterEach(async () => {
      server?.closeAllConnections();
      await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
      server = undefined;
    });

    async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
      server = createServer(handler);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`;
    }

    const loopback = (overrides: Partial<RemoteMcpNetworkPolicy> = {}) =>
      policy({ allowLoopback: true, resolveHost: async () => ['127.0.0.1'], ...overrides });

    it('times out a server that sends headers and then stalls the body', async () => {
      const url = await listen((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"partial":'); // ...and never finishes.
      });

      const started = Date.now();
      const error = await remoteFetch(url, 'url', { method: 'GET' }, loopback({ timeoutMs: 300 }))
        .then(() => null)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RemoteMcpTimeoutError);
      expect(error).toMatchObject({ message: 'Remote request timed out after 300ms' });
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('counts the DNS check against the same timeout', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;
      // A resolver that never answers (dns.lookup can't be cancelled).
      const resolveHost = () => new Promise<string[]>(() => undefined);

      const started = Date.now();
      await expect(
        remoteFetch(
          'https://slow-dns.test/mcp',
          'url',
          {},
          policy({ timeoutMs: 200, resolveHost }),
        ),
      ).rejects.toBeInstanceOf(RemoteMcpTimeoutError);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('strips a UTF-8 byte order mark, like response.text()', async () => {
      const url = await listen((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"ok":"é"}')]));
      });

      const response = await remoteFetch(url, 'url', {}, loopback());
      expect(response.text).toBe('{"ok":"é"}');
      expect(JSON.parse(response.text)).toEqual({ ok: 'é' });
    });

    it('returns status, headers and the whole body when it arrives in time', async () => {
      const url = await listen((_req, res) => {
        res.writeHead(201, { 'X-Test': 'yes' });
        res.write('hello ');
        setTimeout(() => res.end('world'), 20);
      });

      const response = await remoteFetch(url, 'url', { method: 'GET' }, loopback());
      expect(response).toMatchObject({ status: 201, ok: true, text: 'hello world' });
      expect(response.headers.get('x-test')).toBe('yes');
    });

    it('refuses bodies over the cap, streamed or declared', async () => {
      const url = await listen((req, res) => {
        if (req.url?.includes('declared')) {
          res.writeHead(200, { 'Content-Length': String(DEFAULT_MAX_RESPONSE_BYTES + 1) });
          res.write('x');
          return;
        }
        res.writeHead(200); // chunked, no length
        for (let i = 0; i < 20; i += 1) res.write('y'.repeat(8 * 1024));
        res.end();
      });

      await expect(remoteFetch(url, 'url', {}, loopback())).rejects.toBeInstanceOf(
        RemoteMcpResponseTooLargeError,
      );
      await expect(remoteFetch(`${url}?declared`, 'url', {}, loopback())).rejects.toBeInstanceOf(
        RemoteMcpResponseTooLargeError,
      );
      await expect(
        remoteFetch(url, 'url', {}, loopback({ maxResponseBytes: 1024 * 1024 })),
      ).resolves.toMatchObject({ status: 200 });
    });
  });

  describe('discovery pinning', () => {
    const resourceMetadata = (servers: string[]) => () =>
      jsonResponse({ resource: 'https://vendor.test/mcp', authorization_servers: servers });

    it('rejects a resource_metadata challenge on another origin', async () => {
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/mcp': () =>
          new Response('unauthorized', {
            status: 401,
            headers: {
              'WWW-Authenticate': 'Bearer resource_metadata="https://evil.test/.well-known/prm"',
            },
          }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://auth.vendor.test', policy()),
      ).rejects.toThrow(/resource_metadata must be on the MCP server's origin/);
      expect(requests.map((r) => r.url)).not.toContain('https://evil.test/.well-known/prm');
    });

    it('rejects an authorization server other than the pinned issuer', async () => {
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': resourceMetadata([
          'https://evil.test',
        ]),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://auth.vendor.test', policy()),
      ).rejects.toThrow(/authorization server other than https:\/\/auth\.vendor\.test/);
      expect(requests.some((r) => r.url.startsWith('https://evil.test'))).toBe(false);
    });

    it('rejects metadata whose issuer differs from the requested issuer (RFC 8414)', async () => {
      const { fetchMock } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': resourceMetadata([
          'https://auth.vendor.test',
        ]),
        'https://auth.vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({ ...AS_METADATA, issuer: 'https://evil.test' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://auth.vendor.test', policy()),
      ).rejects.toThrow(/issuer does not match/);
    });

    it('rejects discovered endpoints that resolve to internal addresses', async () => {
      const { fetchMock } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': resourceMetadata([
          'https://auth.vendor.test',
        ]),
        'https://auth.vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({ ...AS_METADATA, token_endpoint: 'https://internal.vendor.test/token' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const resolveHost = async (host: string) =>
        host === 'internal.vendor.test' ? ['10.0.0.8'] : [PUBLIC_ADDRESS];

      await expect(
        discoverAuthorization(
          'https://vendor.test/mcp',
          'https://auth.vendor.test',
          policy({ resolveHost }),
        ),
      ).rejects.toThrow(/token_endpoint resolves to a private or internal address/);
    });

    it('keeps every authorization-server metadata redirect hop on the issuer origin', async () => {
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': resourceMetadata([
          'https://auth.vendor.test',
        ]),
        'https://auth.vendor.test/.well-known/oauth-authorization-server': () =>
          new Response(null, {
            status: 302,
            headers: { Location: '/moved/oauth-authorization-server' },
          }),
        'https://auth.vendor.test/moved/oauth-authorization-server': () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'https://cdn.elsewhere.test/as.json' },
          }),
        'https://cdn.elsewhere.test/as.json': () => jsonResponse(AS_METADATA),
        'https://auth.vendor.test/.well-known/openid-configuration': () =>
          new Response(null, {
            status: 301,
            headers: { Location: 'https://auth.vendor.test/oidc.json' },
          }),
        'https://auth.vendor.test/oidc.json': () =>
          jsonResponse({ ...AS_METADATA, token_endpoint: 'https://auth.vendor.test/oidc-token' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const discovered = await discoverAuthorization(
        'https://vendor.test/mcp',
        'https://auth.vendor.test',
        policy(),
      );

      // The same-origin hop was followed; the cross-origin one never fetched.
      expect(requests.map((r) => r.url)).toContain(
        'https://auth.vendor.test/moved/oauth-authorization-server',
      );
      expect(requests.map((r) => r.url)).not.toContain('https://cdn.elsewhere.test/as.json');
      expect(discovered.tokenEndpoint).toBe('https://auth.vendor.test/oidc-token');
    });

    it('turns a malformed advertised resource into a configuration error', async () => {
      const { fetchMock } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': () =>
          jsonResponse({
            resource: 'http://[not-a-host',
            authorization_servers: ['https://auth.vendor.test'],
          }),
        'https://auth.vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse(AS_METADATA),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        discoverAuthorization('https://vendor.test/mcp', 'https://auth.vendor.test', policy()),
      ).rejects.toBeInstanceOf(McpConnectorConfigurationError);
    });

    it('re-checks each redirect hop of public metadata', async () => {
      const { fetchMock, requests } = createFakeFetch({
        'https://vendor.test/.well-known/oauth-protected-resource/mcp': () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'https://internal.vendor.test/prm' },
          }),
        'https://vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({ ...AS_METADATA, issuer: 'https://vendor.test' }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const resolveHost = async (host: string) =>
        host === 'internal.vendor.test' ? ['192.168.0.10'] : [PUBLIC_ADDRESS];

      await discoverAuthorization(
        'https://vendor.test/mcp',
        'https://vendor.test',
        policy({ resolveHost }),
      );

      expect(requests.map((r) => r.url)).not.toContain('https://internal.vendor.test/prm');
    });
  });
});
