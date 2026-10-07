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
        if (key === 'FRONTEND_URL') return 'https://app.example/';
        return undefined;
      }),
    };
    const tokenEncryption = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
      decryptStored: jest.fn((value: string) => value),
    };
    const notifications = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzle as never,
      config as never,
      tokenEncryption as never,
      notifications as never,
    );

    return { service, db, notifications };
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

  it('stores a fixed hosted web return URI without changing the provider callback URI', async () => {
    const { service, db } = buildService();
    const values = jest.fn().mockResolvedValue(undefined);
    db.insert.mockReturnValue({ values });

    const { url } = await service.getWebAuthUrl('user-1', 'org-1');

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        organizationId: 'org-1',
        returnTo: 'web',
        returnUri: 'https://app.example/app/integrations',
        redirectUri: 'https://gateway.example/api/microsoft-oauth/oauth/callback',
      }),
    );
    expect(new URL(url).searchParams.get('redirect_uri')).toBe(
      'https://gateway.example/api/microsoft-oauth/oauth/callback',
    );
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

  it('fires a connected notification only when inserting a brand-new connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([]) })),
          })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const configMock = { get: jest.fn(() => undefined) };
    const tokenEncryptionMock = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
      decryptStored: jest.fn((value: string) => value),
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'offline_access User.Read Calendars.ReadWrite',
    });

    expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'microsoft');
  });

  it('does not fire a connected notification when updating an existing connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'row_1' }]) })),
          })),
        })),
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const configMock = { get: jest.fn(() => undefined) };
    const tokenEncryptionMock = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
      decryptStored: jest.fn((value: string) => value),
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'offline_access User.Read Calendars.ReadWrite',
    });

    expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification on disconnect', async () => {
    const drizzleMock = {
      db: {
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const configMock = { get: jest.fn(() => undefined) };
    const tokenEncryptionMock = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
      decryptStored: jest.fn((value: string) => value),
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );
    const serviceInternals = service as unknown as {
      cleanupMeetingServiceData: () => Promise<void>;
    };
    jest.spyOn(serviceInternals, 'cleanupMeetingServiceData').mockResolvedValue(undefined);

    await service.disconnect('user_1');

    expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'microsoft');
  });

  it('lists all connected user ids', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockResolvedValue([{ userId: 'user_1' }, { userId: 'user_2' }]),
        })),
      },
    };
    const configMock = { get: jest.fn(() => undefined) };
    const tokenEncryptionMock = {
      decrypt: jest.fn(() => 'code-verifier'),
      encrypt: jest.fn((value: string) => value),
      decryptStored: jest.fn((value: string) => value),
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new MicrosoftOAuthService(
      drizzleMock as never,
      configMock as never,
      tokenEncryptionMock as never,
      notificationsMock as never,
    );

    const result = await service.listConnectedUserIds();

    expect(result).toEqual(['user_1', 'user_2']);
  });
});
