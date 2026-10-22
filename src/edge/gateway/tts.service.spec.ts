import {
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_VOICE_ID,
  TtsService,
  TtsUnavailableError,
} from './tts.service';

describe('TtsService', () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('refuses without an API key', async () => {
    delete process.env.ELEVENLABS_API_KEY;
    await expect(new TtsService().stream('hi')).rejects.toBeInstanceOf(TtsUnavailableError);
  });

  it('asks ElevenLabs for streaming PCM in Sarah’s voice', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    delete process.env.ELEVENLABS_VOICE_ID;
    const body = new ReadableStream<Uint8Array>();
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, body });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(new TtsService().stream('Sent to Ali.')).resolves.toBe(body);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://api.elevenlabs.io/v1/text-to-speech/${DEFAULT_TTS_VOICE_ID}/stream?output_format=pcm_24000`,
    );
    expect((init.headers as Record<string, string>)['xi-api-key']).toBe('test-key');
    expect(JSON.parse(init.body as string)).toEqual({
      text: 'Sent to Ali.',
      model_id: DEFAULT_TTS_MODEL,
    });
  });

  it('uses the configured voice when set', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    process.env.ELEVENLABS_VOICE_ID = 'voice_123';
    const fetchMock = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, body: new ReadableStream() });
    global.fetch = fetchMock as unknown as typeof fetch;
    await new TtsService().stream('hi');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/text-to-speech/voice_123/stream');
  });

  it('surfaces upstream failures', async () => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 401, body: null }) as unknown as typeof fetch;
    await expect(new TtsService().stream('hi')).rejects.toThrow('ElevenLabs returned 401');
  });
});
