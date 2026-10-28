import { createFakeFetch, fakeMcpServer, jsonResponse } from '../../../test/mocks/fake-remote-mcp';
import {
  callRemoteTool,
  discoverAuthorization,
  listRemoteTools,
  RemoteMcpHttpError,
} from './remote-mcp.client';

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

      const discovered = await discoverAuthorization('https://vendor.test/v1/mcp', 1_000);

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

      const discovered = await discoverAuthorization('https://vendor.test/mcp', 1_000);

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

      await expect(discoverAuthorization('https://vendor.test/mcp', 1_000)).resolves.toMatchObject({
        issuer: 'https://vendor.test',
      });
    });

    it('rejects plain-http endpoints and missing metadata', async () => {
      const insecure = createFakeFetch({
        'https://vendor.test/.well-known/oauth-authorization-server': () =>
          jsonResponse({ ...AS_METADATA, token_endpoint: 'http://auth.vendor.test/token' }),
      });
      global.fetch = insecure.fetchMock as unknown as typeof fetch;
      await expect(discoverAuthorization('https://vendor.test/mcp', 1_000)).rejects.toThrow(
        /must use https/,
      );

      global.fetch = createFakeFetch({}).fetchMock as unknown as typeof fetch;
      await expect(discoverAuthorization('https://vendor.test/mcp', 1_000)).rejects.toThrow(
        /No OAuth authorization server metadata/,
      );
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
        timeoutMs: 1_000,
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
          { serverUrl: 'https://vendor.test/mcp', accessToken: 'bad', timeoutMs: 1_000 },
          'x',
          {},
        ),
      ).rejects.toMatchObject({ status: 401, constructor: RemoteMcpHttpError });

      await expect(
        callRemoteTool(
          { serverUrl: 'https://vendor.test/mcp', accessToken: 'token', timeoutMs: 1_000 },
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
});
