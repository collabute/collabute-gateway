import { Logger } from '@nestjs/common';
import { of } from 'rxjs';
import { LoggingInterceptor } from './logging.interceptor';

describe('LoggingInterceptor', () => {
  const makeContext = (url = '/api/meetings') => ({
    switchToHttp: () => ({
      getRequest: () => ({
        headers: {},
        method: 'GET',
        url,
        ip: '127.0.0.1',
        get: jest.fn(() => 'test-agent'),
      }),
      getResponse: () => ({ statusCode: 200 }),
    }),
  });

  const runIntercept = async (interceptor: LoggingInterceptor, url?: string) => {
    await new Promise<void>((resolve, reject) => {
      interceptor
        .intercept(makeContext(url) as never, { handle: () => of(null) } as never)
        .subscribe({ complete: resolve, error: reject });
    });
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('logs fast completed requests at log level with duration', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    await runIntercept(new LoggingInterceptor());

    expect(logSpy).toHaveBeenCalledWith(
      expect.stringMatching(/← GET \/api\/meetings \[.+\] 200 \d+ms/),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs slow completed requests (>=1s) at warn level', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const nowSpy = jest.spyOn(Date, 'now');
    // First call captures startTime; later calls report 1.5s elapsed.
    let calls = 0;
    nowSpy.mockImplementation(() => (calls++ === 0 ? 1_000 : 2_500));

    await runIntercept(new LoggingInterceptor());

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/← GET \/api\/meetings \[.+\] 200 1500ms/),
    );
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('←'));
  });

  it('never logs request query values', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();

    await runIntercept(
      new LoggingInterceptor(),
      '/api/oauth/callback?code=oauth-secret&state=sensitive-state',
    );

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('/api/oauth/callback'));
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('oauth-secret'));
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('sensitive-state'));
  });
});
