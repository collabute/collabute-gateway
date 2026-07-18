import { BadRequestException, ForbiddenException, NotAcceptableException } from '@nestjs/common';
import { McpTransportGuard } from './mcp-transport.guard';

function contextFor(headers: Record<string, string | undefined>, method = 'POST') {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers, method }),
    }),
  } as never;
}

describe('McpTransportGuard', () => {
  const config = {
    get: jest.fn((key: string) => (key === 'APP_URL' ? 'https://app.collabute.ai' : undefined)),
  };
  const guard = new McpTransportGuard(config as never);

  it('allows native clients without an Origin header when they accept MCP responses', () => {
    expect(guard.canActivate(contextFor({ accept: 'application/json, text/event-stream' }))).toBe(
      true,
    );
  });

  it('rejects browser requests from an untrusted Origin', () => {
    expect(() =>
      guard.canActivate(
        contextFor({
          origin: 'https://evil.example',
          accept: 'application/json, text/event-stream',
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('accepts configured browser origins', () => {
    expect(
      guard.canActivate(
        contextFor({
          origin: 'https://app.collabute.ai',
          accept: 'application/json, text/event-stream',
        }),
      ),
    ).toBe(true);
  });

  it.each(['application/json', 'text/event-stream'])(
    'rejects a POST that omits one required MCP response type (%s)',
    (accept) => {
      expect(() => guard.canActivate(contextFor({ accept }))).toThrow(NotAcceptableException);
    },
  );

  it('requires a Streamable HTTP-compatible Accept header for POST requests', () => {
    expect(() => guard.canActivate(contextFor({ accept: 'text/html' }))).toThrow(
      NotAcceptableException,
    );
  });

  it('rejects an unsupported MCP protocol version', () => {
    expect(() =>
      guard.canActivate(
        contextFor({
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2099-01-01',
        }),
      ),
    ).toThrow(BadRequestException);
  });

  it('does not require an Accept header for the no-SSE GET response', () => {
    expect(guard.canActivate(contextFor({}, 'GET'))).toBe(true);
  });
});
