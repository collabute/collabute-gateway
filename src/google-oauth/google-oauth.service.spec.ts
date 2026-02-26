import { GoogleOAuthService } from './google-oauth.service';

describe('GoogleOAuthService', () => {
  const drizzleMock = { db: {} };

  const configMock = {
    get: jest.fn((key: string) => {
      if (key === 'GOOGLE_CLIENT_ID') return 'client-id';
      if (key === 'GOOGLE_CLIENT_SECRET') return 'client-secret';
      return undefined;
    }),
  };

  it('generates auth URL with calendar.events.readonly scope only', () => {
    const service = new GoogleOAuthService(
      drizzleMock as never,
      configMock as never,
    );

    const { url } = service.getAuthUrl('user_123', 'http://127.0.0.1:3000/callback');
    const params = new URL(url).searchParams;

    const scope = params.get('scope');
    expect(scope).toBe('https://www.googleapis.com/auth/calendar.events.readonly');
    expect(scope).not.toContain('gmail');
    expect(scope).not.toContain('contacts');
    expect(scope).not.toContain('userinfo');
  });
});
