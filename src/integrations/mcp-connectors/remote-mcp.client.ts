import { createHash, randomBytes } from 'crypto';

/**
 * Stateless helpers for talking to a vendor's remote MCP server over
 * Streamable HTTP and discovering its OAuth authorization server
 * (MCP authorization spec: RFC 9728 protected-resource metadata, then
 * RFC 8414 / OIDC authorization-server metadata).
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'collabute-mcp-connectors', version: '1.0.0' };
const MAX_TOOL_LIST_PAGES = 10;

export interface DiscoveredAuthorization {
  /** RFC 8707 resource indicator sent on authorize/token requests. */
  resource: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  userinfoEndpoint?: string;
  codeChallengeMethodsSupported?: string[];
  tokenEndpointAuthMethodsSupported?: string[];
}

export interface RemoteMcpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export class RemoteMcpHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
    public readonly wwwAuthenticate: string | null = null,
  ) {
    super(`Remote MCP request failed (${status}): ${body.slice(0, 300)}`);
  }
}

export class RemoteMcpRpcError extends Error {
  constructor(
    public readonly code: number | undefined,
    message: string,
  ) {
    super(message);
  }
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(48).toString('base64url');
  return {
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
  };
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchJsonOrNull(
  url: string,
  timeoutMs: number,
): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetchWithTimeout(
      url,
      { headers: { Accept: 'application/json' } },
      timeoutMs,
    );
    if (!response.ok) return null;
    const parsed = JSON.parse(await response.text()) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Only https endpoints (or loopback http for local development) receive credentials. */
export function assertSecureEndpoint(value: string, label: string): string {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(`${label} must use https: ${value}`);
  }
  return url.toString();
}

function wellKnownUrls(base: URL, suffix: string): string[] {
  const path = base.pathname.replace(/\/+$/, '');
  const urls = [];
  if (path) urls.push(`${base.origin}/.well-known/${suffix}${path}`);
  urls.push(`${base.origin}/.well-known/${suffix}`);
  return urls;
}

function parseResourceMetadataUrl(header: string | null): string | null {
  if (!header) return null;
  const match = header.match(/resource_metadata="([^"]+)"/i);
  return match?.[1] ?? null;
}

async function probeResourceMetadataUrl(
  serverUrl: string,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const response = await fetchWithTimeout(
      serverUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Protocol-Version': MCP_PROTOCOL_VERSION,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'discovery',
          method: 'initialize',
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            clientInfo: CLIENT_INFO,
            capabilities: {},
          },
        }),
      },
      timeoutMs,
    );
    if (response.status !== 401) return null;
    return parseResourceMetadataUrl(response.headers.get('www-authenticate'));
  } catch {
    return null;
  }
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Finds the authorization server for an MCP server: the 401 challenge's
 * `resource_metadata`, then path-aware and root protected-resource metadata.
 * Servers that publish no protected-resource metadata (older MCP spec) are
 * treated as their own authorization server at the server origin.
 */
export async function discoverAuthorization(
  serverUrl: string,
  timeoutMs: number,
): Promise<DiscoveredAuthorization> {
  const server = new URL(serverUrl);

  const challengeUrl = await probeResourceMetadataUrl(serverUrl, timeoutMs);
  const resourceMetadataUrls = [
    ...(challengeUrl ? [challengeUrl] : []),
    ...wellKnownUrls(server, 'oauth-protected-resource'),
  ];

  let resourceMetadata: Record<string, unknown> | null = null;
  for (const url of resourceMetadataUrls) {
    resourceMetadata = await fetchJsonOrNull(url, timeoutMs);
    if (resourceMetadata) break;
  }

  const authorizationServers = stringList(resourceMetadata?.authorization_servers) ?? [];
  const issuer = authorizationServers[0] ?? server.origin;
  const advertisedResource = optionalString(resourceMetadata?.resource);
  const resource =
    advertisedResource && new URL(advertisedResource).origin === server.origin
      ? advertisedResource
      : serverUrl;

  const metadata = await fetchAuthorizationServerMetadata(issuer, timeoutMs);
  if (!metadata) {
    throw new Error(`No OAuth authorization server metadata found for ${issuer}`);
  }

  const authorizationEndpoint = optionalString(metadata.authorization_endpoint);
  const tokenEndpoint = optionalString(metadata.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error(`Authorization server ${issuer} metadata lacks authorize/token endpoints`);
  }

  const registrationEndpoint = optionalString(metadata.registration_endpoint);
  const revocationEndpoint = optionalString(metadata.revocation_endpoint);
  const userinfoEndpoint = optionalString(metadata.userinfo_endpoint);

  return {
    resource,
    issuer: optionalString(metadata.issuer) ?? issuer,
    authorizationEndpoint: assertSecureEndpoint(authorizationEndpoint, 'authorization_endpoint'),
    tokenEndpoint: assertSecureEndpoint(tokenEndpoint, 'token_endpoint'),
    registrationEndpoint: registrationEndpoint
      ? assertSecureEndpoint(registrationEndpoint, 'registration_endpoint')
      : undefined,
    revocationEndpoint: revocationEndpoint
      ? assertSecureEndpoint(revocationEndpoint, 'revocation_endpoint')
      : undefined,
    userinfoEndpoint: userinfoEndpoint
      ? assertSecureEndpoint(userinfoEndpoint, 'userinfo_endpoint')
      : undefined,
    codeChallengeMethodsSupported: stringList(metadata.code_challenge_methods_supported),
    tokenEndpointAuthMethodsSupported: stringList(metadata.token_endpoint_auth_methods_supported),
  };
}

async function fetchAuthorizationServerMetadata(
  issuer: string,
  timeoutMs: number,
): Promise<Record<string, unknown> | null> {
  const issuerUrl = new URL(issuer);
  const path = issuerUrl.pathname.replace(/\/+$/, '');
  const candidates = [
    ...wellKnownUrls(issuerUrl, 'oauth-authorization-server').slice(0, path ? 1 : undefined),
    ...wellKnownUrls(issuerUrl, 'openid-configuration').slice(0, path ? 1 : undefined),
    ...(path ? [`${issuerUrl.origin}${path}/.well-known/openid-configuration`] : []),
  ];
  for (const url of candidates) {
    const metadata = await fetchJsonOrNull(url, timeoutMs);
    if (metadata?.authorization_endpoint && metadata?.token_endpoint) return metadata;
  }
  return null;
}

interface McpCallOptions {
  serverUrl: string;
  accessToken: string;
  timeoutMs: number;
}

interface McpEnvelope {
  sessionId: string | null;
  message: Record<string, unknown>;
}

function parseRpcBody(text: string, requestId: string | null): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) return JSON.parse(trimmed) as Record<string, unknown>;

  // Streamable HTTP may answer with an SSE stream: take the response whose id
  // matches the request, ignoring interleaved notifications.
  const messages = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter((line) => line.startsWith('{'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  return (
    messages.find((message) => requestId !== null && message.id === requestId) ??
    messages.reverse().find((message) => 'result' in message || 'error' in message) ??
    {}
  );
}

async function postRpc(
  options: McpCallOptions,
  method: string,
  params: Record<string, unknown>,
  session: { sessionId: string | null; protocolVersion: string },
  notification = false,
): Promise<McpEnvelope> {
  const requestId = notification ? null : `clbt_${randomBytes(8).toString('hex')}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'Mcp-Protocol-Version': session.protocolVersion,
  };
  if (session.sessionId) headers['Mcp-Session-Id'] = session.sessionId;

  const response = await fetchWithTimeout(
    options.serverUrl,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(
        notification
          ? { jsonrpc: '2.0', method, params }
          : { jsonrpc: '2.0', id: requestId, method, params },
      ),
    },
    options.timeoutMs,
  );
  const text = await response.text();
  if (!response.ok) {
    throw new RemoteMcpHttpError(response.status, text, response.headers.get('www-authenticate'));
  }
  return {
    sessionId: response.headers.get('mcp-session-id'),
    message: notification ? {} : parseRpcBody(text, requestId),
  };
}

function unwrapRpcResult(
  message: Record<string, unknown>,
  method: string,
): Record<string, unknown> {
  const error = message.error as { code?: number; message?: string } | undefined;
  if (error) {
    throw new RemoteMcpRpcError(error.code, error.message ?? `Remote MCP ${method} failed`);
  }
  const result = message.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new RemoteMcpRpcError(undefined, `Remote MCP ${method} returned no result`);
  }
  return result as Record<string, unknown>;
}

/**
 * Opens an MCP session (initialize + notifications/initialized) and runs the
 * given requests in it. Servers that do not issue a session id are treated as
 * stateless.
 */
async function withSession<T>(
  options: McpCallOptions,
  run: (
    request: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>,
  ) => Promise<T>,
): Promise<T> {
  const init = await postRpc(
    options,
    'initialize',
    { protocolVersion: MCP_PROTOCOL_VERSION, clientInfo: CLIENT_INFO, capabilities: {} },
    { sessionId: null, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  const initResult = unwrapRpcResult(init.message, 'initialize');
  const session = {
    sessionId: init.sessionId,
    protocolVersion: optionalString(initResult.protocolVersion) ?? MCP_PROTOCOL_VERSION,
  };
  await postRpc(options, 'notifications/initialized', {}, session, true).catch(() => undefined);

  return run(async (method, params) =>
    unwrapRpcResult((await postRpc(options, method, params, session)).message, method),
  );
}

export async function listRemoteTools(options: McpCallOptions): Promise<RemoteMcpTool[]> {
  return withSession(options, async (request) => {
    const tools: RemoteMcpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await request('tools/list', cursor ? { cursor } : {});
      for (const tool of Array.isArray(result.tools) ? result.tools : []) {
        if (tool && typeof tool === 'object' && typeof (tool as RemoteMcpTool).name === 'string') {
          tools.push(tool as RemoteMcpTool);
        }
      }
      cursor = optionalString(result.nextCursor);
      if (!cursor) break;
    }
    return tools;
  });
}

export async function callRemoteTool(
  options: McpCallOptions,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return withSession(options, (request) => request('tools/call', { name, arguments: args }));
}
