import { BadRequestException } from '@nestjs/common';
import { McpOAuthService } from './mcp-oauth.service';

describe('McpOAuthService redirect URI validation', () => {
  function createService() {
    const config = {
      get: (key: string) => {
        if (key === 'API_URL') return 'https://api-dev.collabute.ai';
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
      createService().validateResourceIndicator('https://api-dev.collabute.ai/api/mcp'),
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
        'https://user:password@api-dev.collabute.ai/api/mcp',
      ),
    ).toThrow(BadRequestException);
  });
});

describe('McpOAuthService default scopes', () => {
  function createService() {
    const config = {
      get: (key: string) => {
        if (key === 'API_URL') return 'https://api-dev.collabute.ai';
        if (key === 'MCP_OAUTH_JWT_SECRET') return 'test-secret';
        if (key === 'WORKOS_ACTIONS_SECRET') return 'test-secret';
        if (key === 'MCP_OAUTH_AUTH_CODE_TTL_SECONDS') return 300;
        return undefined;
      },
    };
    const authCodes: Array<Record<string, unknown>> = [];
    const drizzle = {
      db: {
        insert: () => ({
          values: async (values: Record<string, unknown>) => {
            authCodes.push(values);
          },
        }),
      },
    };
    const service = new McpOAuthService(drizzle as never, config as never);
    const grants: Array<{ scopes: string[] }> = [];
    jest
      .spyOn(
        service as unknown as { findOrCreateGrant: (input: { scopes: string[] }) => unknown },
        'findOrCreateGrant',
      )
      .mockImplementation(async (input) => {
        grants.push(input);
        return { id: 'grant_1', clientId: 'client_1' };
      });
    return { service, authCodes, grants };
  }

  const authorize = (service: McpOAuthService, scopes?: string[]) =>
    service.authorizeCodeGrant({
      clientId: 'clbt_mcp_client_1',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      userId: 'usr_1',
      organizationId: 'org_1',
      scopes,
      codeChallenge: 'challenge',
      codeChallengeMethod: 'S256',
    });

  it('does not grant linear:write to a client that sends no scope', async () => {
    const { service, authCodes, grants } = createService();

    const registered = service.registerPublicClient({
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
    });
    const authorization = await authorize(service, undefined);

    expect(registered.scope.split(' ')).not.toContain('linear:write');
    expect(registered.scope.split(' ')).toContain('linear:read');
    expect(authorization.scope.split(' ')).not.toContain('linear:write');
    expect(grants[0].scopes).not.toContain('linear:write');
    expect(authCodes[0].scopes).not.toContain('linear:write');
    expect(service.normalizeScopesFromScopeString('  ')).not.toContain('linear:write');
  });

  it('grants linear:write when the client asks for it by name', async () => {
    const { service, authCodes } = createService();

    const registered = service.registerPublicClient({ scope: 'linear:read linear:write' });
    const authorization = await authorize(service, ['linear:read', 'linear:write']);

    expect(registered.scope).toBe('linear:read linear:write');
    expect(authorization.scope).toBe('linear:read linear:write');
    expect(authCodes[0].scopes).toEqual(['linear:read', 'linear:write']);
  });

  it('defaults internal tokens without scopes to the default scopes', async () => {
    const { service, grants } = createService();
    jest
      .spyOn(service as unknown as { issueTokens: () => Promise<unknown> }, 'issueTokens')
      .mockResolvedValue({ accessToken: 'at', expiresIn: 900, refreshToken: 'rt' });

    const omitted = await service.issueInternalAccessToken({
      userId: 'usr_1',
      organizationId: 'org_1',
      scopes: [],
    });
    const explicit = await service.issueInternalAccessToken({
      userId: 'usr_1',
      organizationId: 'org_1',
      scopes: ['linear:read', 'linear:write'],
    });

    expect(omitted.scopes).not.toContain('linear:write');
    expect(grants[0].scopes).not.toContain('linear:write');
    expect(explicit.scopes).toEqual(['linear:read', 'linear:write']);
  });

  it('does not advertise linear:write in the 401 challenge clients copy into authorize', () => {
    const { service } = createService();
    const header = service.getBearerAuthenticateHeader();
    expect(header).toContain('linear:read');
    expect(header).not.toContain('linear:write');
  });

  it('drops the retired jira:read and slack:read scopes instead of rejecting them', async () => {
    const { service, authCodes } = createService();

    const registered = service.registerPublicClient({ scope: 'meeting:read slack:read jira:read' });
    const authorization = await authorize(service, ['meeting:read', 'jira:read', 'slack:read']);

    expect(registered.scope).toBe('meeting:read');
    expect(authorization.scope).toBe('meeting:read');
    expect(authCodes[0].scopes).toEqual(['meeting:read']);
    expect(service.normalizeScopesFromScopeString('')).not.toContain('slack:read');
    expect(service.getBearerAuthenticateHeader()).not.toMatch(/jira:read|slack:read/);
  });
});
