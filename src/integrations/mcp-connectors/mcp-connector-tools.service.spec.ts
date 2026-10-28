import { createFakeFetch, fakeMcpServer } from '../../../test/mocks/fake-remote-mcp';
import { createConnectorFixture, LINEAR } from '../../../test/mocks/mcp-connectors-fixture';
import { McpConnectorToolsService } from './mcp-connector-tools.service';

describe('McpConnectorToolsService', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  function setup() {
    const fixture = createConnectorFixture();
    global.fetch = fixture.fetchMock as unknown as typeof fetch;
    const connectors = fixture.createService();
    const tools = new McpConnectorToolsService(fixture.config, connectors);
    return { ...fixture, connectors, tools };
  }

  const toolsListCalls = (rpcLog: Array<{ method: string }>) =>
    rpcLog.filter((entry) => entry.method === 'tools/list').length;

  it('namespaces remote tools and classifies read-only vs write from annotations', async () => {
    const { tools, seedLinearConnection } = setup();
    seedLinearConnection('user-1');

    const listed = await tools.listToolsForUser('user-1');

    expect(listed.map((tool) => [tool.name, tool.readOnly])).toEqual([
      ['linear.list_issues', true],
      ['linear.create_issue', false],
      ['linear.update_issue', false],
      ['linear.search_tasks', true],
    ]);
    expect(listed[0]).toMatchObject({
      upstreamName: 'list_issues',
      description: '[Linear] List issues',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      annotations: { readOnlyHint: true, title: 'Linear: list_issues' },
    });
    // Missing inputSchema gets an empty object schema.
    expect(listed[2].inputSchema).toEqual({ type: 'object', properties: {} });
  });

  it('caches tools/list per user and provider until the connection changes', async () => {
    const { tools, connectors, seedLinearConnection, linearServer } = setup();
    seedLinearConnection('user-1');
    seedLinearConnection('user-2');

    await tools.listToolsForUser('user-1');
    await tools.listToolsForUser('user-1');
    expect(toolsListCalls(linearServer.rpcLog)).toBe(1);

    await tools.listToolsForUser('user-2');
    expect(toolsListCalls(linearServer.rpcLog)).toBe(2);

    await connectors.disconnect('user-1', LINEAR);
    expect(await tools.listToolsForUser('user-1')).toEqual([]);
    seedLinearConnection('user-1');
    await tools.listToolsForUser('user-1');
    expect(toolsListCalls(linearServer.rpcLog)).toBe(3);
  });

  it('skips providers the user has not connected or whose listing fails', async () => {
    const { tools, seedLinearConnection, validTokens } = setup();
    expect(await tools.listToolsForUser('user-1')).toEqual([]);

    seedLinearConnection('user-1', { refreshTokenEncrypted: null });
    validTokens.linear.length = 0; // server now rejects every token
    expect(await tools.listToolsForUser('user-1')).toEqual([]);
  });

  it('proxies tools/call with the user token and passes the result through', async () => {
    const { tools, seedLinearConnection, linearServer } = setup();
    seedLinearConnection('user-1');

    const result = await tools.callTool('user-1', LINEAR, 'create_issue', { title: 'Bug' });

    expect(result).toEqual({
      content: [{ type: 'text', text: 'ran create_issue' }],
      isError: false,
    });
    const call = linearServer.rpcLog.find((entry) => entry.method === 'tools/call')!;
    expect(call).toEqual({
      method: 'tools/call',
      params: { name: 'create_issue', arguments: { title: 'Bug' } },
      token: 'linear-access',
    });
  });

  it('refreshes once and retries when the server answers 401', async () => {
    const { tools, seedLinearConnection, validTokens, tokenRequests, linearServer } = setup();
    seedLinearConnection('user-1');
    validTokens.linear.splice(validTokens.linear.indexOf('linear-access'), 1); // revoked upstream

    const result = await tools.callTool('user-1', LINEAR, 'list_issues', {});

    expect(result.isError).toBe(false);
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0].get('grant_type')).toBe('refresh_token');
    expect(linearServer.rpcLog.find((e) => e.method === 'tools/call')?.token).toBe(
      'linear-access-1',
    );
  });

  it('caps oversized results', async () => {
    const { tools, seedLinearConnection } = setup();
    seedLinearConnection('user-1');
    const server = fakeMcpServer({
      tools: [],
      acceptedTokens: () => ['linear-access'],
      callResult: () => ({ content: [{ type: 'text', text: 'x'.repeat(20_000) }], isError: false }),
    });
    global.fetch = createFakeFetch({ 'https://mcp.linear.app/mcp': server.handler })
      .fetchMock as unknown as typeof fetch;

    const result = await tools.callTool('user-1', LINEAR, 'get_issue', {});

    expect(result.isError).toBe(false);
    expect(result.data).toEqual({ truncated: true, maxBytes: 10_000 });
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(Buffer.byteLength(text)).toBe(10_000);
  });

  it('resolves only names that belong to a configured provider', () => {
    const { tools } = setup();
    expect(tools.resolveName('linear.create_issue')).toEqual({
      provider: LINEAR,
      upstreamName: 'create_issue',
    });
    expect(tools.resolveName('linear.')).toBeNull();
    expect(tools.resolveName('posthog.run_query')).toBeNull();
    expect(tools.resolveName('system.ping')).toBeNull();
  });
});
