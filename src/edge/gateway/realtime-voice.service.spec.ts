import type { ConfigService } from '@/core/config/config.service';
import {
  REALTIME_VOICE_ALLOWED_MODELS,
  RealtimeVoiceModelNotAllowedError,
  RealtimeVoiceService,
  resolveRealtimeVoiceSettings,
} from './realtime-voice.service';

function configWith(values: Record<string, string | undefined>): ConfigService {
  return { get: jest.fn((key: string) => values[key]) } as unknown as ConfigService;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

describe('resolveRealtimeVoiceSettings', () => {
  it('defaults to Grok Voice with the model default voice', () => {
    expect(resolveRealtimeVoiceSettings(undefined, undefined)).toEqual({
      model: 'spacexai/grok-voice-3.0',
      voice: '',
    });
    expect(resolveRealtimeVoiceSettings('  ', ' ')).toEqual({
      model: 'spacexai/grok-voice-3.0',
      voice: '',
    });
  });

  it('uses the configured voice name', () => {
    expect(resolveRealtimeVoiceSettings('spacexai/grok-voice-3.0', ' Ara ')).toEqual({
      model: 'spacexai/grok-voice-3.0',
      voice: 'Ara',
    });
  });

  it.each(['openai/gpt-live-1', 'google/gemini-3.8-live', 'spacexai/grok-voice-2.0'])(
    'refuses %s, which is not on the zero-data-retention allow-list',
    (model) => {
      expect(REALTIME_VOICE_ALLOWED_MODELS).not.toContain(model);
      expect(() => resolveRealtimeVoiceSettings(model, undefined)).toThrow(
        RealtimeVoiceModelNotAllowedError,
      );
      expect(() => resolveRealtimeVoiceSettings(model, undefined)).toThrow(/not an allowed/);
    },
  );
});

describe('RealtimeVoiceService', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('mints a client secret for the realtime model and builds the socket URL', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ token: 'vcst_abc', expiresAt: 1_900_000_000 }));
    const service = new RealtimeVoiceService(
      configWith({ AI_GATEWAY_API_KEY: 'gw-key', REALTIME_VOICE_NAME: 'Ara' }),
    );

    const token = await service.mint();

    expect(token).toEqual({
      token: 'vcst_abc',
      url: 'wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=spacexai%2Fgrok-voice-3.0',
      model: 'spacexai/grok-voice-3.0',
      voice: 'Ara',
      expiresAt: new Date(1_900_000_000 * 1000).toISOString(),
      sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://ai-gateway.vercel.sh/v1/realtime/client-secrets');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer gw-key',
      'Content-Type': 'application/json',
      'ai-gateway-protocol-version': '0.0.1',
      'ai-gateway-auth-method': 'api-key',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'spacexai/grok-voice-3.0',
      expiresIn: 120,
    });
  });

  it('falls back to now + TTL when the gateway omits expiresAt', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ token: 'vcst_abc' }));
    const service = new RealtimeVoiceService(configWith({ AI_GATEWAY_API_KEY: 'gw-key' }));
    const before = Date.now();
    const { expiresAt } = await service.mint();
    const at = Date.parse(expiresAt);
    expect(at).toBeGreaterThanOrEqual(before + 120_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it('refuses a model outside the allow-list without calling AI Gateway', async () => {
    const service = new RealtimeVoiceService(
      configWith({ AI_GATEWAY_API_KEY: 'gw-key', REALTIME_VOICE_MODEL: 'openai/gpt-live-1' }),
    );
    await expect(service.mint()).rejects.toBeInstanceOf(RealtimeVoiceModelNotAllowedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs instead of crashing at startup when the model is not allowed', () => {
    const service = new RealtimeVoiceService(
      configWith({ REALTIME_VOICE_MODEL: 'openai/gpt-live-1' }),
    );
    const logger = (service as unknown as { logger: { error: jest.Mock } }).logger;
    const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(() => service.onModuleInit()).not.toThrow();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('openai/gpt-live-1'));
  });

  it('fails without an AI Gateway key', async () => {
    const service = new RealtimeVoiceService(configWith({}));
    await expect(service.mint()).rejects.toThrow('AI Gateway is not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails on an upstream error or a missing token', async () => {
    const service = new RealtimeVoiceService(configWith({ AI_GATEWAY_API_KEY: 'gw-key' }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'nope' }, 401));
    await expect(service.mint()).rejects.toThrow('failed with 401');
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await expect(service.mint()).rejects.toThrow('invalid token');
  });
});
