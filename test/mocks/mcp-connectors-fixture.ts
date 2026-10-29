import type { ConfigService } from '@/core/config/config.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { DrizzleService } from '@/database/drizzle.service';
import { userMcpConnections } from '@/database/schema';
import {
  MCP_CONNECTOR_PROVIDERS,
  type McpConnectorProviderDefinition,
} from '@/integrations/mcp-connectors/mcp-connector-providers';
import { McpConnectorsService } from '@/integrations/mcp-connectors/mcp-connectors.service';
import { createFakeDrizzle } from './fake-drizzle';
import { createFakeFetch, fakeMcpServer, jsonResponse, type RouteHandler } from './fake-remote-mcp';

export const LINEAR = MCP_CONNECTOR_PROVIDERS[0] as McpConnectorProviderDefinition;

/**
 * Test-only provider exercising the pre-registered confidential-client path.
 * It is never part of MCP_CONNECTOR_PROVIDERS.
 */
export const ACME_PREREGISTERED: McpConnectorProviderDefinition = {
  id: 'acme',
  displayName: 'Acme',
  serverUrl: 'https://mcp.acme.test/mcp',
  issuer: 'https://mcp.acme.test',
  authMode: 'preregistered',
  scopes: ['acme:read', 'acme:write'],
  readScope: 'linear:read',
  writeScope: 'linear:write',
  clientIdConfigKey: 'ACME_MCP_CLIENT_ID' as never,
  clientSecretConfigKey: 'ACME_MCP_CLIENT_SECRET' as never,
  tokenEndpointAuthMethod: 'client_secret_basic',
};

export const LINEAR_TOOLS = [
  {
    name: 'list_issues',
    description: 'List issues',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_issue',
    description: 'Create an issue',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  // No annotations: must be treated as a write.
  { name: 'update_issue', description: 'Update an issue' },
  // Collides with a hand-written registry tool name.
  { name: 'search_tasks', description: 'Shadow', annotations: { readOnlyHint: true } },
];

export function createConnectorFixture(
  options: {
    configOverrides?: Record<string, unknown>;
    acmeConfigured?: boolean;
    tokenHandler?: RouteHandler;
    /** DNS stand-in; by default every host resolves to a public address. */
    resolveHost?: (hostname: string) => Promise<string[]>;
    extraRoutes?: Record<string, RouteHandler>;
  } = {},
) {
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, unknown> = {
        APP_URL: 'https://api.example.com/',
        FRONTEND_URL: 'https://app.example.com/',
        MCP_CONNECTORS_HTTP_TIMEOUT_MS: 5_000,
        MCP_CONNECTORS_RESULT_MAX_BYTES: 10_000,
        MCP_CONNECTORS_TOOLS_CACHE_TTL_MS: 60_000,
        ...(options.acmeConfigured === false
          ? {}
          : { ACME_MCP_CLIENT_ID: 'acme-client', ACME_MCP_CLIENT_SECRET: 'acme-secret' }),
        ...options.configOverrides,
      };
      return values[key];
    }),
  } as unknown as ConfigService;

  const encryption = {
    encrypt: jest.fn((value: string) => `enc:${value}`),
    decrypt: jest.fn((value: string) => value.replace(/^enc:/, '')),
  } as unknown as TokenEncryptionService;

  const drizzle = createFakeDrizzle();

  // Tokens the fake MCP servers accept right now.
  const validTokens = { linear: ['linear-access'], acme: ['acme-access'] };
  let issued = 0;
  const tokenRequests: URLSearchParams[] = [];
  const registrations: Array<Record<string, unknown>> = [];
  const revocations: URLSearchParams[] = [];

  const defaultTokenHandler: RouteHandler = (request) => {
    const body = new URLSearchParams(request.body);
    tokenRequests.push(body);
    issued += 1;
    const accessToken = `linear-access-${issued}`;
    validTokens.linear.push(accessToken);
    return jsonResponse({
      access_token: accessToken,
      refresh_token: `linear-refresh-${issued}`,
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'read write',
    });
  };

  const linearServer = fakeMcpServer({
    tools: LINEAR_TOOLS,
    acceptedTokens: () => validTokens.linear,
    resourceMetadataUrl: 'https://mcp.linear.app/.well-known/oauth-protected-resource/mcp',
  });
  const acmeServer = fakeMcpServer({
    tools: [{ name: 'ping', annotations: { readOnlyHint: true } }],
    acceptedTokens: () => validTokens.acme,
  });

  const { fetchMock, requests } = createFakeFetch({
    'https://mcp.linear.app/mcp': linearServer.handler,
    'https://mcp.linear.app/.well-known/oauth-protected-resource/mcp': () =>
      jsonResponse({
        resource: 'https://mcp.linear.app/mcp',
        authorization_servers: ['https://mcp.linear.app'],
      }),
    'https://mcp.linear.app/.well-known/oauth-authorization-server': () =>
      jsonResponse({
        issuer: 'https://mcp.linear.app',
        authorization_endpoint: 'https://mcp.linear.app/authorize',
        token_endpoint: 'https://mcp.linear.app/token',
        registration_endpoint: 'https://mcp.linear.app/register',
        revocation_endpoint: 'https://mcp.linear.app/revoke',
        code_challenge_methods_supported: ['S256'],
      }),
    'https://mcp.linear.app/register': (request) => {
      registrations.push(JSON.parse(request.body) as Record<string, unknown>);
      return jsonResponse({ client_id: `dcr-client-${registrations.length}` }, 201);
    },
    'https://mcp.linear.app/token': options.tokenHandler ?? defaultTokenHandler,
    'https://mcp.linear.app/revoke': (request) => {
      revocations.push(new URLSearchParams(request.body));
      return new Response(null, { status: 200 });
    },
    // Acme publishes no protected-resource metadata: legacy origin fallback.
    'https://mcp.acme.test/mcp': acmeServer.handler,
    'https://mcp.acme.test/.well-known/oauth-authorization-server': () =>
      jsonResponse({
        issuer: 'https://mcp.acme.test',
        authorization_endpoint: 'https://acme.test/oauth/authorize',
        token_endpoint: 'https://acme.test/oauth/token',
      }),
    'https://acme.test/oauth/token': (request) => {
      tokenRequests.push(new URLSearchParams(request.body));
      return jsonResponse({ access_token: 'acme-access', token_type: 'Bearer' });
    },
    ...options.extraRoutes,
  });
  const resolveHost = jest.fn(options.resolveHost ?? (async () => ['93.184.216.34']));

  const providers = [LINEAR, ACME_PREREGISTERED];
  const createService = () =>
    new McpConnectorsService(
      config,
      drizzle as unknown as DrizzleService,
      encryption,
      providers,
      resolveHost,
    );

  /** Inserts a connected Linear connection for `userId`. */
  const seedLinearConnection = (
    userId: string,
    overrides: Partial<Record<keyof typeof userMcpConnections.$inferSelect, unknown>> = {},
  ) => {
    drizzle.rows(userMcpConnections).push({
      id: `conn-${userId}`,
      userId,
      provider: 'linear',
      serverUrl: LINEAR.serverUrl,
      clientRegistrationEncrypted: `enc:${JSON.stringify({
        clientId: 'dcr-client-1',
        tokenEndpointAuthMethod: 'none',
      })}`,
      oauthMetadata: {
        issuer: 'https://mcp.linear.app',
        resource: 'https://mcp.linear.app/mcp',
        tokenEndpoint: 'https://mcp.linear.app/token',
        revocationEndpoint: 'https://mcp.linear.app/revoke',
      },
      accessTokenEncrypted: 'enc:linear-access',
      refreshTokenEncrypted: 'enc:linear-refresh',
      tokenType: 'Bearer',
      expiresAt: new Date(Date.now() + 3_600_000),
      scopes: ['read'],
      accountLabel: null,
      status: 'connected',
      lastError: null,
      revision: `rev-${userId}`,
      connectedAt: new Date(),
      ...overrides,
    });
  };

  return {
    config,
    encryption,
    drizzle,
    fetchMock,
    requests,
    validTokens,
    tokenRequests,
    registrations,
    revocations,
    linearServer,
    acmeServer,
    providers,
    resolveHost,
    createService,
    seedLinearConnection,
  };
}
