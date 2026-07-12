import { MicrosoftOAuthController } from './microsoft-oauth.controller';
import type { MicrosoftOAuthService } from './microsoft-oauth.service';

describe('MicrosoftOAuthController hosted return targets', () => {
  const microsoftOAuth = {
    getConfigurationError: jest.fn(() => null),
    getAuthUrl: jest.fn(),
    getMobileAuthUrl: jest.fn(),
    getWebAuthUrl: jest.fn(),
  };
  const controller = new MicrosoftOAuthController(
    microsoftOAuth as unknown as MicrosoftOAuthService,
    { get: jest.fn() } as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    microsoftOAuth.getConfigurationError.mockReturnValue(null);
  });

  it('uses a fixed hosted web flow only for explicit returnTo=web', async () => {
    microsoftOAuth.getWebAuthUrl.mockResolvedValue({ url: 'https://login.example', state: 'state' });

    await controller.getHostedOAuthUrl(
      { id: 'user-1', activeOrganizationId: 'org-1' } as never,
      'web',
    );

    expect(microsoftOAuth.getWebAuthUrl).toHaveBeenCalledWith('user-1', 'org-1');
    expect(microsoftOAuth.getMobileAuthUrl).not.toHaveBeenCalled();
  });

  it('preserves the mobile hosted flow', async () => {
    microsoftOAuth.getMobileAuthUrl.mockResolvedValue({
      url: 'https://login.example',
      state: 'state',
    });

    await controller.getHostedOAuthUrl({ id: 'user-1' } as never, 'mobile');

    expect(microsoftOAuth.getMobileAuthUrl).toHaveBeenCalledWith('user-1', undefined);
    expect(microsoftOAuth.getWebAuthUrl).not.toHaveBeenCalled();
  });

  it('does not allow a hosted website URI through the desktop returnUri contract', async () => {
    await expect(
      controller.getAuthUrl({ id: 'user-1' } as never, {
        returnUri: 'https://app.example/app/integrations',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(microsoftOAuth.getAuthUrl).not.toHaveBeenCalled();
  });
});
