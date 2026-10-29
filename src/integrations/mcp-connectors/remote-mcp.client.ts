import { createHash, randomBytes } from 'crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Stateless helpers for talking to a vendor's remote MCP server over
 * Streamable HTTP and discovering its OAuth authorization server
 * (MCP authorization spec: RFC 9728 protected-resource metadata, then
 * RFC 8414 / OIDC authorization-server metadata).
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'collabute-mcp-connectors', version: '1.0.0' };
const MAX_TOOL_LIST_PAGES = 10;
const MAX_DISCOVERY_REDIRECTS = 3;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Where outbound connector requests may go. Every URL is checked before it is
 * fetched: https only (plain-http loopback only outside production), and the
 * host must not resolve to a private, link-local, loopback or otherwise
 * internal address.
 */
export interface RemoteMcpNetworkPolicy {
  timeoutMs: number;
  /** Allow http://localhost and loopback addresses (local development only). */
  allowLoopback: boolean;
  /** Resolves a hostname to its addresses. Defaults to dns.lookup. */
  resolveHost?: (hostname: string) => Promise<string[]>;
}

const INTERNAL_V4: Array<[string, number]> = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['169.254.0.0', 16], // link-local (cloud metadata)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];
const INTERNAL_V6: Array<[string, number]> = [
  ['::', 128], // unspecified
  ['64:ff9b::', 96], // NAT64 onto IPv4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

const internalAddresses = new BlockList();
for (const [network, prefix] of INTERNAL_V4) internalAddresses.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of INTERNAL_V6) internalAddresses.addSubnet(network, prefix, 'ipv6');
const loopbackAddresses = new BlockList();
loopbackAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackAddresses.addAddress('::1', 'ipv6');

export class RemoteMcpUrlError extends Error {}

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

async function fetchWithTimeout(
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

async function defaultResolveHost(hostname: string): Promise<string[]> {
  return (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
}

function addressFamily(address: string): 'ipv4' | 'ipv6' {
  return isIP(address) === 6 ? 'ipv6' : 'ipv4';
}

/**
 * Checks a URL before Collabute sends anything to it (see
 * RemoteMcpNetworkPolicy). Throws RemoteMcpUrlError; never fetches.
 */
export async function assertSafeUrl(
  value: string,
  label: string,
  policy: RemoteMcpNetworkPolicy,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new RemoteMcpUrlError(`${label} is not a valid URL`);
  }
  if (url.username || url.password) {
    throw new RemoteMcpUrlError(`${label} must not contain credentials`);
  }
  const loopbackName = LOOPBACK_HOSTS.includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackName)) {
    throw new RemoteMcpUrlError(`${label} must use https: ${url.origin}`);
  }
  if (loopbackName && !policy.allowLoopback) {
    throw new RemoteMcpUrlError(`${label} must not point at localhost: ${url.origin}`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await (policy.resolveHost ?? defaultResolveHost)(host);
  } catch {
    throw new RemoteMcpUrlError(`${label} host could not be resolved: ${url.hostname}`);
  }
  if (addresses.length === 0) {
    throw new RemoteMcpUrlError(`${label} host could not be resolved: ${url.hostname}`);
  }
  for (const address of addresses) {
    const family = addressFamily(address);
    const loopback = loopbackAddresses.check(address, family);
    if ((loopback && !policy.allowLoopback) || internalAddresses.check(address, family)) {
      throw new RemoteMcpUrlError(
        `${label} resolves to a private or internal address: ${url.hostname}`,
      );
    }
  }
  return url;
}

/**
 * Fetches a checked URL. Redirects are never followed: a 3xx comes back as a
 * non-ok response, so credentials can't be forwarded to another host.
 */
export async function remoteFetch(
  value: string,
  label: string,
  init: RequestInit,
  policy: RemoteMcpNetworkPolicy,
): Promise<Response> {
  const url = await assertSafeUrl(value, label, policy);
  return fetchWithTimeout(url.toString(), { ...init, redirect: 'manual' }, policy.timeoutMs);
}

/** GETs public JSON metadata, following a few redirects, each one re-checked. */
async function fetchJsonOrNull(
  url: string,
  label: string,
  policy: RemoteMcpNetworkPolicy,
): Promise<Record<string, unknown> | null> {
  try {
    let target = url;
    for (let hop = 0; hop <= MAX_DISCOVERY_REDIRECTS; hop += 1) {
      const response = await remoteFetch(
        target,
        label,
        { headers: { Accept: 'application/json' } },
        policy,
      );
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        target = new URL(location, target).toString();
        continue;
      }
      if (!response.ok) return null;
      const parsed = JSON.parse(await response.text()) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    }
    return null;
  } catch {
    return null;
  }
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
  policy: RemoteMcpNetworkPolicy,
): Promise<string | null> {
  try {
    const response = await remoteFetch(
      serverUrl,
      'MCP server URL',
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
      policy,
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
 * `resource_metadata` (same origin as the server only), then path-aware and
 * root protected-resource metadata. Servers that publish no protected-resource
 * metadata (older MCP spec) are treated as their own authorization server.
 *
 * The authorization server is pinned: `expectedIssuer` (from the provider
 * registry) must be the one the resource names, and its metadata must state
 * that exact issuer (RFC 8414 section 3.3).
 */
export async function discoverAuthorization(
  serverUrl: string,
  expectedIssuer: string,
  policy: RemoteMcpNetworkPolicy,
): Promise<DiscoveredAuthorization> {
  const server = await assertSafeUrl(serverUrl, 'MCP server URL', policy);

  const challengeUrl = await probeResourceMetadataUrl(serverUrl, policy);
  if (challengeUrl) {
    let challengeOrigin: string | null = null;
    try {
      challengeOrigin = new URL(challengeUrl, server).origin;
    } catch {
      challengeOrigin = null;
    }
    if (challengeOrigin !== server.origin) {
      throw new RemoteMcpUrlError(
        `resource_metadata must be on the MCP server's origin (${server.origin})`,
      );
    }
  }
  const resourceMetadataUrls = [
    ...(challengeUrl ? [new URL(challengeUrl, server).toString()] : []),
    ...wellKnownUrls(server, 'oauth-protected-resource'),
  ];

  let resourceMetadata: Record<string, unknown> | null = null;
  for (const url of resourceMetadataUrls) {
    resourceMetadata = await fetchJsonOrNull(url, 'resource metadata URL', policy);
    if (resourceMetadata) break;
  }

  const authorizationServers = stringList(resourceMetadata?.authorization_servers) ?? [];
  if (authorizationServers.length > 0 && !authorizationServers.includes(expectedIssuer)) {
    throw new RemoteMcpUrlError(
      `MCP server names an authorization server other than ${expectedIssuer}`,
    );
  }
  const issuer = expectedIssuer;
  const advertisedResource = optionalString(resourceMetadata?.resource);
  const resource =
    advertisedResource && new URL(advertisedResource).origin === server.origin
      ? advertisedResource
      : serverUrl;

  const metadata = await fetchAuthorizationServerMetadata(issuer, policy);
  if (!metadata) {
    throw new Error(`No OAuth authorization server metadata found for ${issuer}`);
  }
  if (metadata.issuer !== issuer) {
    throw new RemoteMcpUrlError(`Authorization server metadata issuer does not match ${issuer}`);
  }

  const authorizationEndpoint = optionalString(metadata.authorization_endpoint);
  const tokenEndpoint = optionalString(metadata.token_endpoint);
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error(`Authorization server ${issuer} metadata lacks authorize/token endpoints`);
  }

  const registrationEndpoint = optionalString(metadata.registration_endpoint);
  const revocationEndpoint = optionalString(metadata.revocation_endpoint);
  const userinfoEndpoint = optionalString(metadata.userinfo_endpoint);
  const checked = async (value: string | undefined, label: string) =>
    value ? (await assertSafeUrl(value, label, policy)).toString() : undefined;

  return {
    resource,
    issuer,
    authorizationEndpoint: (await checked(authorizationEndpoint, 'authorization_endpoint'))!,
    tokenEndpoint: (await checked(tokenEndpoint, 'token_endpoint'))!,
    registrationEndpoint: await checked(registrationEndpoint, 'registration_endpoint'),
    revocationEndpoint: await checked(revocationEndpoint, 'revocation_endpoint'),
    userinfoEndpoint: await checked(userinfoEndpoint, 'userinfo_endpoint'),
    codeChallengeMethodsSupported: stringList(metadata.code_challenge_methods_supported),
    tokenEndpointAuthMethodsSupported: stringList(metadata.token_endpoint_auth_methods_supported),
  };
}

async function fetchAuthorizationServerMetadata(
  issuer: string,
  policy: RemoteMcpNetworkPolicy,
): Promise<Record<string, unknown> | null> {
  const issuerUrl = new URL(issuer);
  const path = issuerUrl.pathname.replace(/\/+$/, '');
  const candidates = [
    ...wellKnownUrls(issuerUrl, 'oauth-authorization-server').slice(0, path ? 1 : undefined),
    ...wellKnownUrls(issuerUrl, 'openid-configuration').slice(0, path ? 1 : undefined),
    ...(path ? [`${issuerUrl.origin}${path}/.well-known/openid-configuration`] : []),
  ];
  for (const url of candidates) {
    const metadata = await fetchJsonOrNull(url, 'authorization server metadata URL', policy);
    if (metadata?.authorization_endpoint && metadata?.token_endpoint) return metadata;
  }
  return null;
}

interface McpCallOptions {
  serverUrl: string;
  accessToken: string;
  policy: RemoteMcpNetworkPolicy;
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

  const response = await remoteFetch(
    options.serverUrl,
    'MCP server URL',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(
        notification
          ? { jsonrpc: '2.0', method, params }
          : { jsonrpc: '2.0', id: requestId, method, params },
      ),
    },
    options.policy,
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
