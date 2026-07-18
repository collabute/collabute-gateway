import { CorsInterceptor } from './cors.interceptor';
import type { ConfigService } from '@/core/config/config.service';

describe('CorsInterceptor', () => {
  it('allows landing origin preflight requests', async () => {
    const configService = {
      get: jest.fn((key: string) => {
        if (key === 'LANDING_URL') return 'https://collabute.ai';
        if (key === 'FRONTEND_URL') return 'https://app.collabute.ai';
        if (key === 'APP_URL') return 'https://api.collabute.ai';
        return undefined;
      }),
      isDevelopment: false,
    };

    const interceptor = new CorsInterceptor(configService as unknown as ConfigService);
    const response = {
      setHeader: jest.fn(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
    };
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'OPTIONS',
          headers: {
            origin: 'https://collabute.ai',
          },
        }),
        getResponse: () => response,
      }),
    };

    await new Promise<void>((resolve, reject) => {
      interceptor
        .intercept(context as never, { handle: jest.fn() } as never)
        .subscribe({ complete: resolve, error: reject });
    });

    expect(response.setHeader).toHaveBeenCalledWith(
      'Access-Control-Allow-Origin',
      'https://collabute.ai',
    );
    expect(response.setHeader).toHaveBeenCalledWith(
      'Access-Control-Allow-Headers',
      expect.stringContaining('MCP-Protocol-Version'),
    );
    expect(response.status).toHaveBeenCalledWith(204);
    expect(response.send).toHaveBeenCalledTimes(1);
  });
});
