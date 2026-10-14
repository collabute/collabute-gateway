import { UnauthorizedException } from '@nestjs/common';
import { McpAuthGuard } from './mcp-auth.guard';

function contextFor(authorization: string) {
  const request: Record<string, unknown> = { headers: { authorization } };
  const response = { setHeader: jest.fn() };
  return {
    request,
    context: {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as never,
  };
}

function createGuard(isMember = true) {
  const rateLimiter = { assertWithinLimit: jest.fn() };
  const oauthService = {
    authenticateAccessToken: jest.fn().mockResolvedValue({
      tokenId: 'oauth_1',
      userId: 'user-1',
      organizationId: 'org-1',
      scopes: ['memory:read'],
      clientId: 'cursor',
      authFlow: 'access_token',
    }),
    isActiveMember: jest.fn().mockResolvedValue(isMember),
    getBearerAuthenticateHeader: jest.fn(() => 'Bearer'),
  };
  const agentTokens = {
    authenticateToken: jest.fn().mockResolvedValue({
      tokenId: 'key-1',
      userId: 'user-1',
      organizationId: 'org-1',
      scopes: ['memory:read'],
    }),
  };
  const guard = new McpAuthGuard(rateLimiter as never, oauthService as never, agentTokens as never);
  return { guard, oauthService, agentTokens };
}

describe('McpAuthGuard', () => {
  it('accepts an API key from a current member', async () => {
    const { guard, oauthService, agentTokens } = createGuard();
    const { request, context } = contextFor('Bearer clbt_pat_abc.secret');

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(agentTokens.authenticateToken).toHaveBeenCalledWith('clbt_pat_abc.secret');
    expect(oauthService.authenticateAccessToken).not.toHaveBeenCalled();
    expect(request.mcpAuth).toMatchObject({ tokenId: 'pat_key-1', userId: 'user-1' });
  });

  it('rejects an API key once its owner has left the organization', async () => {
    const { guard } = createGuard(false);
    const { context } = contextFor('Bearer clbt_pat_abc.secret');

    await expect(guard.canActivate(context)).rejects.toThrow(UnauthorizedException);
  });

  it('still authenticates OAuth access tokens', async () => {
    const { guard, oauthService, agentTokens } = createGuard();
    const { context } = contextFor('Bearer oauth-token');

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(oauthService.authenticateAccessToken).toHaveBeenCalledWith('oauth-token');
    expect(agentTokens.authenticateToken).not.toHaveBeenCalled();
  });
});
