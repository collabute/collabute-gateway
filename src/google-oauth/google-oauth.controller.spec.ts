import { Test, TestingModule } from '@nestjs/testing';
import { GoogleOAuthController } from './google-oauth.controller';
import { GoogleOAuthService } from './google-oauth.service';
import { ConfigService } from '@/config/config.service';

describe('GoogleOAuthController', () => {
  let controller: GoogleOAuthController;

  const googleOAuthMock = {
    exchangeCode: jest.fn(),
    getUserInfo: jest.fn(),
    saveTokens: jest.fn(),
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

  it('completes callback when user info lookup fails', async () => {
    const tokens = {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'https://www.googleapis.com/auth/calendar.events.readonly',
    };

    googleOAuthMock.exchangeCode.mockResolvedValue(tokens);
    googleOAuthMock.getUserInfo.mockRejectedValue(
      new Error('Missing userinfo scope'),
    );
    googleOAuthMock.saveTokens.mockResolvedValue(undefined);

    const result = await controller.handleCallback(
      { id: 'user_1' } as never,
      {
        code: 'auth-code',
        redirectUri: 'http://127.0.0.1:3000/callback',
      },
    );

    expect(result).toEqual({ success: true, email: undefined });
    expect(googleOAuthMock.saveTokens).toHaveBeenCalledWith(
      'user_1',
      tokens,
      undefined,
    );
  });
});
