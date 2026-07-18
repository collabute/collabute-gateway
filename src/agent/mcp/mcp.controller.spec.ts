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
});
