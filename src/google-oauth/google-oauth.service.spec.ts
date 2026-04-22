import { GoogleOAuthService } from './google-oauth.service';

describe('GoogleOAuthService', () => {
  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
      return undefined;
    }),
  };

  it('generates auth URL with calendar and email scopes only', () => {
    const drizzleMock = { db: {} };
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);

    const { url } = service.getAuthUrl('user_123', 'http://127.0.0.1:3000/callback');
    const params = new URL(url).searchParams;

    const scope = params.get('scope');
    expect(scope).toBe(
      'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/userinfo.email',
    );
    expect(scope).not.toContain('gmail');
    expect(scope).not.toContain('contacts');
    expect(scope).not.toContain('profile');
  });

  it('recovers missing email from Google and persists it during status check', async () => {
    const limitMock = jest.fn().mockResolvedValue([{ email: null, expiresAt: new Date(Date.now() + 3600000) }]);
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
    const service = new GoogleOAuthService(drizzleMock as never, configMock as never);

    jest.spyOn(service, 'getAccessToken').mockResolvedValue('access-token');
    jest.spyOn(service, 'getUserInfo').mockResolvedValue({
      email: 'calendar@example.com',
      verified_email: true,
    });

    await expect(service.isConnected('user_123')).resolves.toEqual({
      connected: true,
      email: 'calendar@example.com',
    });

    expect(updateMock).toHaveBeenCalled();
    expect(updateSetMock).toHaveBeenCalledWith({ email: 'calendar@example.com' });
  });
});
