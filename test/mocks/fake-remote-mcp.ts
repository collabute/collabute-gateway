/**
 * A fetch stand-in for remote MCP connector tests: routes requests by URL to
 * handlers and records every call. MCP JSON-RPC requests to `mcpServerUrl`
 * are answered by a tiny fake Streamable HTTP server.
 */

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  /** The caller's abort signal, for handlers that stall until it fires. */
  signal?: AbortSignal;
}

export type RouteHandler = (request: RecordedRequest) => Response | Promise<Response>;

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function createFakeFetch(routes: Record<string, RouteHandler>) {
  const requests: RecordedRequest[] = [];
  const fetchMock = jest.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const request: RecordedRequest = {
      url,
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined || init.body === null ? '' : String(init.body),
      signal: init.signal ?? undefined,
    };
    requests.push(request);
    const handler = routes[url];
    return handler ? handler(request) : new Response('not found', { status: 404 });
  });
  return { fetchMock, requests };
}

export interface FakeMcpServerOptions {
  tools: Array<Record<string, unknown>>;
  /** Access tokens the server accepts; others get 401. */
  acceptedTokens: () => string[];
  callResult?: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  /** Answer tools/list with an SSE stream instead of JSON. */
  sse?: boolean;
}

/** Fake Streamable HTTP MCP server; unauthenticated requests get a 401 challenge. */
export function fakeMcpServer(options: FakeMcpServerOptions & { resourceMetadataUrl?: string }) {
  const rpcLog: Array<{ method: string; params: Record<string, unknown>; token: string }> = [];
  const handler: RouteHandler = (request) => {
    const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    const rpc = JSON.parse(request.body || '{}') as {
      id?: string;
      method: string;
      params?: Record<string, unknown>;
    };
    if (!options.acceptedTokens().includes(token)) {
      return new Response('unauthorized', {
        status: 401,
        headers: options.resourceMetadataUrl
          ? { 'WWW-Authenticate': `Bearer resource_metadata="${options.resourceMetadataUrl}"` }
          : {},
      });
    }
    rpcLog.push({ method: rpc.method, params: rpc.params ?? {}, token });
    if (!rpc.id) return new Response(null, { status: 202 });

    let result: Record<string, unknown>;
    switch (rpc.method) {
      case 'initialize':
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: {} },
          },
          200,
          { 'Mcp-Session-Id': 'session-1' },
        );
      case 'tools/list':
        result = { tools: options.tools };
        if (options.sse) {
          const events = [
            `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: {} })}`,
            `data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result })}`,
          ];
          return new Response(`${events.join('\n\n')}\n\n`, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        break;
      case 'tools/call': {
        const params = rpc.params as { name: string; arguments: Record<string, unknown> };
        result = options.callResult?.(params.name, params.arguments) ?? {
          content: [{ type: 'text', text: `ran ${params.name}` }],
          isError: false,
        };
        break;
      }
      default:
        return jsonResponse({
          jsonrpc: '2.0',
          id: rpc.id,
          error: { code: -32601, message: 'nope' },
        });
    }
    return jsonResponse({ jsonrpc: '2.0', id: rpc.id, result });
  };
  return { handler, rpcLog };
}
