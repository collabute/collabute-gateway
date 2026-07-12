import { Test, TestingModule } from '@nestjs/testing';
import { GoogleOAuthController } from './google-oauth.controller';
import { GoogleOAuthService } from './google-oauth.service';
import { ConfigService } from '@/core/config/config.service';

describe('GoogleOAuthController', () => {
  let controller: GoogleOAuthController;

  const googleOAuthMock = {
    getAuthUrl: jest.fn(),
    getHostedAuthUrl: jest.fn(),
    getHostedReturnTarget: jest.fn(),
    handleHostedCallback: jest.fn(),
    exchangeCode: jest.fn(),
    getUserInfo: jest.fn(),
    saveTokens: jest.fn(),
    activateMeetingServiceCalendar: jest.fn(),
  };

  const configMock = {
    get: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [GoogleOAuthController],
      providers: [
        { provide: GoogleOAuthService, useValue: googleOAuthMock },
        { provide: ConfigService, useValue: configMock },
      ],
    }).compile();

    controller = module.get<GoogleOAuthController>(GoogleOAuthController);
  });

  it('keeps the desktop auth-url endpoint restricted to localhost callbacks', async () => {
    await expect(
      controller.getAuthUrl({ id: 'user_1' } as never, {
        redirectUri: 'https://dev.collabute.ai/app/integrations',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(googleOAuthMock.getAuthUrl).not.toHaveBeenCalled();
  });

  it('starts and completes an explicit hosted web OAuth flow', async () => {
    googleOAuthMock.getHostedAuthUrl.mockReturnValue({
      url: 'https://google.example',
      state: 'signed',
    });
    googleOAuthMock.getHostedReturnTarget.mockReturnValue('web');
    googleOAuthMock.handleHostedCallback.mockResolvedValue({ returnTo: 'web' });
    configMock.get.mockImplementation((key: string) =>
      key === 'FRONTEND_URL' ? 'https://dev.collabute.ai/' : undefined,
    );

    expect(
      await controller.getHostedOAuthUrl(
        { id: 'user_1', activeOrganizationId: 'org_1' } as never,
        'web',
      ),
    ).toEqual({ url: 'https://google.example', state: 'signed' });
    expect(googleOAuthMock.getHostedAuthUrl).toHaveBeenCalledWith('user_1', 'web', 'org_1');

    const response = { redirect: jest.fn() } as never;
    await controller.handleHostedCallback('code', 'signed', undefined, response);
    expect((response as { redirect: jest.Mock }).redirect).toHaveBeenCalledWith(
      'https://dev.collabute.ai/app/integrations?provider=google&status=success',
    );
  });

  it('completes callback when user info lookup fails', async () => {
    const tokens = {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
    };

    googleOAuthMock.exchangeCode.mockResolvedValue(tokens);
    googleOAuthMock.getUserInfo.mockRejectedValue(new Error('Missing userinfo scope'));
    googleOAuthMock.saveTokens.mockResolvedValue(undefined);
    googleOAuthMock.activateMeetingServiceCalendar.mockResolvedValue(undefined);

    const result = await controller.handleCallback({ id: 'user_1' } as never, {
      code: 'auth-code',
      redirectUri: 'http://127.0.0.1:3000/callback',
    });

    expect(result).toEqual({ success: true, email: undefined });
    expect(googleOAuthMock.saveTokens).toHaveBeenCalledWith('user_1', tokens, undefined);
    expect(googleOAuthMock.activateMeetingServiceCalendar).toHaveBeenCalledWith(
      'user_1',
      undefined,
    );
  });

  it('does not block the callback on meeting-service calendar activation', async () => {
    const tokens = {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope:
        'https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/contacts.readonly',
    };
    const activation = new Promise<void>(() => undefined);

    googleOAuthMock.exchangeCode.mockResolvedValue(tokens);
    googleOAuthMock.getUserInfo.mockResolvedValue({ email: 'user@example.com' });
    googleOAuthMock.saveTokens.mockResolvedValue(undefined);
    googleOAuthMock.activateMeetingServiceCalendar.mockReturnValue(activation);

    const result = await controller.handleCallback(
      {
        id: 'user_1',
        activeOrganizationId: 'org_1',
      } as never,
      {
        code: 'auth-code',
        redirectUri: 'http://127.0.0.1:3000/callback',
      },
    );

    expect(result).toEqual({ success: true, email: 'user@example.com' });
    expect(googleOAuthMock.activateMeetingServiceCalendar).toHaveBeenCalledWith('user_1', 'org_1');
  });
});
