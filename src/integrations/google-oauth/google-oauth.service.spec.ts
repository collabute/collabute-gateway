import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { GoogleOAuthService } from './google-oauth.service';

describe('GoogleOAuthService', () => {
  const passthroughTokenEncryption = {
    encrypt: (value: string) => value,
    decryptStored: (value: string) => value,
  };
  const drizzleMock = { db: {} };
  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
      if (key === 'GOOGLE_WEB_CLIENT_ID') return 'web-client-id';
      if (key === 'GOOGLE_WEB_CLIENT_SECRET') return 'web-client-secret';
      if (key === 'GOOGLE_CALENDAR_WEB_CLIENT_ID') return 'calendar-web-client-id';
      if (key === 'GOOGLE_CALENDAR_WEB_CLIENT_SECRET') return 'calendar-web-client-secret';
      if (key === 'INTERNAL_SERVICE_KEY') return 'internal-secret';
      if (key === 'APP_URL') return 'https://api.collabute.com';
      return undefined;
    }),
  };

  it('generates auth URL with calendar, email, and read-only contacts scopes', () => {
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );

    const { url } = service.getAuthUrl('user_123', 'http://127.0.0.1:3000/callback');
    const params = new URL(url).searchParams;

    expect(params.get('client_id')).toBe('client-id');
    const scope = params.get('scope');
    expect(scope).toBe(
      [
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/contacts.readonly',
      ].join(' '),
    );
    expect(scope).not.toContain('gmail');
    expect(scope).not.toContain('profile');
    expect(scope).not.toContain('contacts.other.readonly');
  });

  it('generates mobile auth URL with hosted callback and signed state', async () => {
    const drizzleMock = { db: {} };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );
    const { url, state } = service.getMobileAuthUrl('user_123');
    const params = new URL(url).searchParams;

    expect(params.get('redirect_uri')).toBe(
      'https://api.collabute.com/api/google-oauth/oauth/callback',
    );
    expect(params.get('client_id')).toBe('calendar-web-client-id');
    expect(params.get('state')).toBe(state);

    jest.spyOn(service, 'exchangeCode').mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });
    jest.spyOn(service, 'saveTokens').mockResolvedValue(undefined);
    jest.spyOn(service, 'activateMeetingServiceCalendar').mockResolvedValue(undefined);

    await expect(service.handleMobileCallback('auth-code', state)).resolves.toEqual({
      email: 'calendar@example.com',
    });
    expect(service.exchangeCode).toHaveBeenCalledWith(
      'auth-code',
      'https://api.collabute.com/api/google-oauth/oauth/callback',
      'calendar',
    );
    expect(service.saveTokens).toHaveBeenCalledWith(
      'user_123',
      expect.objectContaining({ access_token: 'access-token' }),
      'calendar@example.com',
      'calendar',
    );
  });

  it('binds the hosted web return target and organization into signed state', async () => {
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );
    const { url, state } = service.getHostedAuthUrl('user_123', 'web', 'org_123');

    expect(new URL(url).searchParams.get('redirect_uri')).toBe(
      'https://api.collabute.com/api/google-oauth/oauth/callback',
    );
    expect(new URL(url).searchParams.get('client_id')).toBe('calendar-web-client-id');
    expect(service.getHostedReturnTarget(state)).toBe('web');

    jest.spyOn(service, 'exchangeCode').mockResolvedValue({
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });
    jest.spyOn(service, 'saveTokens').mockResolvedValue(undefined);
    const activate = jest.spyOn(service, 'activateMeetingServiceCalendar').mockResolvedValue();

    await expect(service.handleHostedCallback('auth-code', state)).resolves.toEqual({
      email: 'calendar@example.com',
      returnTo: 'web',
    });
    expect(activate).toHaveBeenCalledWith('user_123', 'org_123');

    const decoded = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
    decoded.organizationId = 'org_attacker';
    expect(() =>
      service.getHostedReturnTarget(Buffer.from(JSON.stringify(decoded)).toString('base64url')),
    ).toThrow('Invalid Google OAuth state signature');
  });

  it('uses the dedicated Calendar client credentials when exchanging a hosted authorization code', async () => {
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'access-token',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: 'scope',
      }),
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.exchangeCode(
        'auth-code',
        'https://api.collabute.com/api/google-oauth/oauth/callback',
        'calendar',
      );
    } finally {
      global.fetch = originalFetch;
    }

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = new URLSearchParams(request.body as string);
    expect(body.get('client_id')).toBe('calendar-web-client-id');
    expect(body.get('client_secret')).toBe('calendar-web-client-secret');
  });

  it('uses the issuing web client credentials when refreshing a hosted token', async () => {
    const updateWhereMock = jest.fn().mockResolvedValue(undefined);
    const updateSetMock = jest.fn().mockReturnValue({ where: updateWhereMock });
    const selectLimitMock = jest.fn().mockResolvedValue([
      {
        accessToken: 'expired-token',
        refreshToken: 'refresh-token',
        expiresAt: new Date(Date.now() - 60_000),
        clientKind: 'hosted',
      },
    ]);
    const service = new GoogleOAuthService(
      {
        db: {
          select: jest.fn().mockReturnValue({
            from: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({ limit: selectLimitMock }),
            }),
          }),
          update: jest.fn().mockReturnValue({ set: updateSetMock }),
        },
      } as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: 'fresh-token',
        expires_in: 3600,
        token_type: 'Bearer',
        scope: 'scope',
      }),
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await expect(service.getAccessToken('user_123')).resolves.toBe('fresh-token');
    } finally {
      global.fetch = originalFetch;
    }

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = new URLSearchParams(request.body as string);
    expect(body.get('client_id')).toBe('web-client-id');
    expect(body.get('client_secret')).toBe('web-client-secret');
  });

  it('recovers missing email from Google and persists it during status check', async () => {
    const limitMock = jest.fn().mockResolvedValue([
      {
        email: null,
        expiresAt: new Date(Date.now() + 3600000),
        scopes: [
          'https://www.googleapis.com/auth/calendar.events.readonly',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/contacts.readonly',
        ].join(' '),
      },
    ]);
    const whereMock = jest.fn().mockReturnValue({ limit: limitMock });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    const selectMock = jest.fn().mockReturnValue({ from: fromMock });
    const updateWhereMock = jest.fn().mockResolvedValue(undefined);
    const updateSetMock = jest.fn().mockReturnValue({ where: updateWhereMock });
    const updateMock = jest.fn().mockReturnValue({ set: updateSetMock });
    const drizzleMock = {
      db: {
        select: selectMock,
        update: updateMock,
      },
    };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );

    jest.spyOn(service, 'getAccessToken').mockResolvedValue('access-token');
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });

    await expect(service.isConnected('user_123')).resolves.toEqual({
      connected: true,
      email: 'calendar@example.com',
      needsReauth: false,
    });

    expect(updateMock).toHaveBeenCalled();
    expect(updateSetMock).toHaveBeenCalledWith({ email: 'calendar@example.com' });
  });

  it('flags needsReauth when stored scopes are missing contacts.readonly', async () => {
    const limitMock = jest.fn().mockResolvedValue([
      {
        email: 'calendar@example.com',
        expiresAt: new Date(Date.now() + 3600000),
        scopes: [
          'https://www.googleapis.com/auth/calendar.events.readonly',
          'https://www.googleapis.com/auth/userinfo.email',
        ].join(' '),
      },
    ]);
    const whereMock = jest.fn().mockReturnValue({ limit: limitMock });
    const fromMock = jest.fn().mockReturnValue({ where: whereMock });
    const selectMock = jest.fn().mockReturnValue({ from: fromMock });
    const service = new GoogleOAuthService(
      { db: { select: selectMock } } as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );

    await expect(service.isConnected('user_123')).resolves.toEqual({
      connected: true,
      email: 'calendar@example.com',
      needsReauth: true,
    });
  });

  it('activates meeting-service calendar after Google connect', async () => {
    const service = new GoogleOAuthService(
      drizzleMock as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
          if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
          if (key === 'MEETING_SERVICE_URL') return 'http://meeting-service';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-key';
          return undefined;
        }),
      } as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => '',
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const serviceInternals = service as unknown as {
        activateMeetingServiceCalendar: (userId: string, organizationId: string) => Promise<void>;
      };
      await serviceInternals.activateMeetingServiceCalendar('user-1', 'org-1');
    } finally {
      global.fetch = originalFetch;
    }

    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service/calendar/internal/register-watch',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'x-internal-service-key': 'internal-key',
        }),
        body: JSON.stringify({
          userId: 'user-1',
          organizationId: 'org-1',
          provider: 'google',
        }),
      }),
    );
  });

  it('cleans up meeting-service calendar data on disconnect', async () => {
    const deleteWhere = jest.fn().mockResolvedValue(undefined);
    const service = new GoogleOAuthService(
      {
        db: {
          delete: jest.fn().mockReturnValue({
            where: deleteWhere,
          }),
        },
      } as never,
      {
        get: jest.fn((key: string) => {
          if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
          if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
          if (key === 'MEETING_SERVICE_URL') return 'http://meeting-service';
          if (key === 'INTERNAL_SERVICE_KEY') return 'internal-key';
          return undefined;
        }),
      } as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      passthroughTokenEncryption as never,
    );

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => '',
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      await service.disconnect('user-1');
    } finally {
      global.fetch = originalFetch;
    }

    expect(deleteWhere).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://meeting-service/calendar/internal/cleanup',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          'x-user-id': 'user-1',
          'x-internal-service-key': 'internal-key',
        }),
      }),
    );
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
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      notificationsMock as never,
      passthroughTokenEncryption as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });

    expect(notificationsMock.notifyConnected).toHaveBeenCalledWith('user_1', 'google');
  });

  it('does not fire a connected notification when updating an existing connection', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({
            where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([{ id: 'row_1' }]) })),
          })),
        })),
        insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
        })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      notificationsMock as never,
      passthroughTokenEncryption as never,
    );

    await service.saveTokens('user_1', {
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });

    expect(notificationsMock.notifyConnected).not.toHaveBeenCalled();
  });

  it('fires a disconnected notification on disconnect', async () => {
    const drizzleMock = {
      db: {
        delete: jest.fn(() => ({ where: jest.fn().mockResolvedValue(undefined) })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      notificationsMock as never,
      passthroughTokenEncryption as never,
    );
    const serviceInternals = service as unknown as {
      cleanupMeetingServiceData: () => Promise<void>;
    };
    jest.spyOn(serviceInternals, 'cleanupMeetingServiceData').mockResolvedValue(undefined);

    await service.disconnect('user_1');

    expect(notificationsMock.notifyDisconnected).toHaveBeenCalledWith('user_1', 'google');
  });

  it('lists all connected user ids', async () => {
    const drizzleMock = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn().mockResolvedValue([{ userId: 'user_1' }, { userId: 'user_2' }]),
        })),
      },
    };
    const notificationsMock = { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() };
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
      notificationsMock as never,
      passthroughTokenEncryption as never,
    );

    const result = await service.listConnectedUserIds();

    expect(result).toEqual(['user_1', 'user_2']);
  });

  it('stores tokens encrypted and reads both encrypted and legacy plaintext rows', async () => {
    const encryption = new TokenEncryptionService({
      get: () => '0123456789abcdef0123456789abcdef',
    } as never);
    const inserted: Array<Record<string, unknown>> = [];
    const stored: Array<Record<string, unknown>> = [];
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({ limit: jest.fn(async () => stored.splice(0, 1)) })),
        })),
      })),
      insert: jest.fn(() => ({
        values: jest.fn(async (values: Record<string, unknown>) => {
          inserted.push(values);
        }),
      })),
    };
    const service = new GoogleOAuthService(
      { db } as never,
      configMock as never,
      { notifyConnected: jest.fn(), notifyDisconnected: jest.fn() } as never,
      encryption as never,
    );

    await service.saveTokens('user_123', {
      access_token: 'ya29.fresh',
      refresh_token: '1//refresh',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'scope',
    });

    expect(inserted[0].accessToken).not.toBe('ya29.fresh');
    expect(encryption.decrypt(inserted[0].accessToken as string)).toBe('ya29.fresh');
    expect(encryption.decrypt(inserted[0].refreshToken as string)).toBe('1//refresh');

    const valid = new Date(Date.now() + 3600_000);
    stored.push({ ...inserted[0], expiresAt: valid });
    await expect(service.getAccessToken('user_123')).resolves.toBe('ya29.fresh');

    stored.push({ accessToken: 'ya29.legacy', refreshToken: '1//legacy', expiresAt: valid });
    await expect(service.getAccessToken('user_123')).resolves.toBe('ya29.legacy');
  });
});
