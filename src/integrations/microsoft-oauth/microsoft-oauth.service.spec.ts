import { MicrosoftOAuthService } from './microsoft-oauth.service';

describe('MicrosoftOAuthService', () => {
  const buildService = () => {
    const db = {
      select: jest.fn(),
      update: jest.fn(),
      insert: jest.fn(),
      delete: jest.fn(),
    };
    const drizzle = { db };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'MICROSOFT_CLIENT_ID') return 'client-id';
        if (key === 'MICROSOFT_CLIENT_SECRET') return 'client-secret';
        if (key === 'MICROSOFT_TENANT_ID') return 'common';
        if (key === 'APP_URL') return 'https://gateway.example';
        return undefined;
      }),
    };
    const tokenEncryption = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
    };
    const service = new MicrosoftOAuthService(
      drizzle as never,
      config as never,
      tokenEncryption as never,
    );

    return { service, db };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('treats offline_access as valid when a refresh token is stored', () => {
    const { service } = buildService();

    expect(
      service.hasRequiredScopes('Calendars.ReadWrite User.Read profile openid email', true),
    ).toBe(true);
    expect(
      service.hasRequiredScopes('Calendars.ReadWrite User.Read profile openid email', false),
    ).toBe(false);
  });

  it('rejects OAuth callback accounts that cannot read calendars', async () => {
    const { service, db } = buildService();
    const stateRow = {
      id: 'state-1',
      userId: 'user-1',
      organizationId: 'org-1',
      codeVerifierEncrypted: 'encrypted-verifier',
      redirectUri: 'https://gateway.example/api/microsoft-oauth/oauth/callback',
      returnUri: 'collabute://integrations/outlook/complete',
    };

    db.select.mockReturnValue({
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([stateRow]),
        }),
      }),
    });
    db.update.mockReturnValue({
      set: jest.fn().mockReturnValue({
        where: jest.fn().mockResolvedValue(undefined),
      }),
    });

    jest.spyOn(service, 'exchangeCode').mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'Calendars.ReadWrite User.Read profile openid email',
    });
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      mail: 'user@example.com',
      userPrincipalName: 'user@example.com',
      displayName: 'User',
    });
    const saveTokensSpy = jest.spyOn(service, 'saveTokens');
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => '',
    } as Response);

    const redirect = await service.handleOAuthCallback({
      code: 'oauth-code',
      state: 'oauth-state',
    });

    expect(redirect).toBe(
      'collabute://integrations/outlook/complete?provider=microsoft&status=error&error=calendar_not_accessible',
    );
    expect(saveTokensSpy).not.toHaveBeenCalled();
  });
});
