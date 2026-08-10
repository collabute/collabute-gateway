import { BadRequestException } from '@nestjs/common';
import { McpOAuthService } from './mcp-oauth.service';

describe('McpOAuthService redirect URI validation', () => {
  function createService() {
    const config = {
      get: (key: string) => {
        if (key === 'API_URL') return 'https://collabute-gateway-dev.up.railway.app';
        if (key === 'MCP_OAUTH_JWT_SECRET') return 'test-secret';
        if (key === 'WORKOS_ACTIONS_SECRET') return 'test-secret';
        if (key === 'MCP_OAUTH_ISSUER') return undefined;
        if (key === 'APP_URL') return undefined;
        return undefined;
      },
    };

    return new McpOAuthService({} as never, config as never);
  }

  it('accepts https redirect URIs', () => {
    const service = createService();
    expect(service.validateClientRedirect('https://example.com/callback')).toBe(
      'https://example.com/callback',
    );
  });

  it('accepts localhost http redirect URIs', () => {
    const service = createService();
    expect(service.validateClientRedirect('http://localhost:3000/callback')).toBe(
      'http://localhost:3000/callback',
    );
  });

  it('normalizes loopback hostnames to localhost', () => {
    const service = createService();
    expect(service.validateClientRedirect('http://127.0.0.1:8787/callback')).toBe(
      'http://localhost:8787/callback',
    );
  });

  it('accepts native app redirect URIs used by Cursor', () => {
    const service = createService();
    expect(service.validateClientRedirect('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(
      'cursor://anysphere.cursor-mcp/oauth/callback',
    );
  });

  it('rejects unsafe script/file URI schemes', () => {
    const service = createService();
    expect(() => service.validateClientRedirect('javascript:alert(1)')).toThrow(
      BadRequestException,
    );
    expect(() => service.validateClientRedirect('file:///tmp/callback')).toThrow(
      BadRequestException,
    );
  });

  it('rejects non-localhost http redirect URIs', () => {
    const service = createService();
    expect(() => service.validateClientRedirect('http://example.com/callback')).toThrow(
      BadRequestException,
    );
  });

  it('accepts the canonical MCP resource indicator', () => {
    expect(() =>
      createService().validateResourceIndicator(
        'https://collabute-gateway-dev.up.railway.app/api/mcp',
      ),
    ).not.toThrow();
  });

  it('rejects cross-resource OAuth token requests', () => {
    expect(() =>
      createService().validateResourceIndicator('https://attacker.example/api/mcp'),
    ).toThrow(BadRequestException);
  });

  it('rejects a resource indicator that embeds credentials', () => {
    expect(() =>
      createService().validateResourceIndicator(
        'https://user:password@collabute-gateway-dev.up.railway.app/api/mcp',
      ),
    ).toThrow(BadRequestException);
  });
});
