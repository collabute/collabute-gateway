import { McpController } from './mcp.controller';

describe('McpController Streamable HTTP endpoint', () => {
  const controller = new McpController({} as never, {} as never, {} as never);

  it('returns 405 to GET because no server-initiated SSE stream is offered', () => {
    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockReturnThis(),
      end: jest.fn(),
    };

    controller.stream(response as never);

    expect(response.status).toHaveBeenCalledWith(405);
    expect(response.setHeader).toHaveBeenCalledWith('Allow', 'POST');
    expect(response.end).toHaveBeenCalledTimes(1);
  });

  it('negotiates the protocol version requested by a supported client', async () => {
    const response = await (
      controller as never as {
        dispatch: (
          request: unknown,
          auth: unknown,
        ) => Promise<{ result: { protocolVersion: string } }>;
      }
    ).dispatch(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'hermes', version: '0.18.2' },
        },
      },
      {},
    );

    expect(response.result.protocolVersion).toBe('2025-11-25');
  });

  it('captures initialize metadata with PostHog MCP analytics', async () => {
    const analytics = {
      isEnabled: jest.fn().mockReturnValue(false),
      captureMcpInitialize: jest.fn(),
      prepareMcpToolCall: jest.fn((_: string, args: Record<string, unknown> | undefined) => ({
        args,
        isMissingCapability: false,
      })),
    };
    const controller = new McpController(
      {} as never,
      { log: jest.fn() } as never,
      analytics as never,
    );

    await controller.handle(
      {
        headers: {},
        mcpAuth: {
          tokenId: 'token_1',
          userId: 'user_1',
          organizationId: 'org_1',
          scopes: [],
          clientId: 'claude-code',
          authFlow: 'oauth',
        },
      } as never,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'Claude Code', version: '1.0.0' },
        },
      },
    );

    expect(analytics.captureMcpInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: 'user_1',
        groups: { organization: 'org_1' },
        protocolVersion: '2025-11-25',
        clientName: 'Claude Code',
        clientVersion: '1.0.0',
      }),
    );
  });

  it('captures each advertised tool and each tool call with redacted credentials', async () => {
    const registry = {
      listToolsForAuth: jest.fn().mockResolvedValue({
        tools: [{ name: 'meeting.list_recent' }, { name: 'memory.search' }],
      }),
      callTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'done' }] }),
    };
    const analytics = {
      isEnabled: jest.fn().mockReturnValue(false),
      captureMcpToolsList: jest.fn(),
      captureMcpToolCall: jest.fn(),
      prepareMcpTools: jest.fn((tools: unknown[]) => tools),
      prepareMcpToolCall: jest.fn((_: string, args: Record<string, unknown> | undefined) => {
        const { context, ...toolArgs } = args ?? {};
        return {
          args: toolArgs,
          intent: typeof context === 'string' ? context : undefined,
          intentSource: typeof context === 'string' ? 'context_parameter' : undefined,
          isMissingCapability: false,
        };
      }),
    };
    const controller = new McpController(
      registry as never,
      { log: jest.fn() } as never,
      analytics as never,
    );
    const request = {
      headers: {},
      mcpAuth: {
        tokenId: 'token_1',
        userId: 'user_1',
        organizationId: 'org_1',
        scopes: ['meeting:read'],
      },
    } as never;

    await controller.handle(request, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    await controller.handle(request, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'meeting.list_recent',
        arguments: {
          limit: 5,
          apiKey: 'never-send-this',
          context: 'Find meetings to prepare for this afternoon.',
        },
      },
    });

    expect(analytics.captureMcpToolsList).toHaveBeenCalledWith(
      expect.objectContaining({
        toolNames: ['meeting.list_recent', 'memory.search'],
      }),
    );
    expect(analytics.captureMcpToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'meeting.list_recent',
        parameters: { limit: 5, apiKey: '[REDACTED]' },
        intent: 'Find meetings to prepare for this afternoon.',
        isError: false,
      }),
    );
    expect(registry.callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        args: { limit: 5, apiKey: 'never-send-this' },
      }),
    );
  });
});
