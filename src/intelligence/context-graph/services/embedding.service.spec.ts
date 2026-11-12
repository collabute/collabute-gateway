import { Logger } from '@nestjs/common';
import { EmbeddingService } from './embedding.service';

function setup() {
  const redis = {
    isAvailable: () => true,
    getJSON: jest.fn(async () => null),
    setJSON: jest.fn(async () => undefined),
  };
  const service = new EmbeddingService(
    { get: (key: string) => (key === 'OPENROUTER_API_KEY' ? 'test-key' : undefined) } as never,
    redis as never,
  );
  const create = jest.fn(async (body: { input: string[] }) => ({
    data: body.input.map(() => ({ embedding: [0.5, 0.25] })),
  }));
  (service as unknown as { client: unknown }).client = { embeddings: { create } };
  return { service, redis, create };
}

describe('EmbeddingService.embedBatch options', () => {
  it('passes the abort signal and retries to the provider call', async () => {
    const { service, create } = setup();
    const controller = new AbortController();

    await service.embedBatch(['hello'], { signal: controller.signal, maxRetries: 0 });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ input: ['hello'] }), {
      signal: controller.signal,
      maxRetries: 0,
    });
  });

  it('caches for 30 days by default, for the given TTL, or not at all', async () => {
    const { service, redis } = setup();

    await service.embedBatch(['memory text']);
    await service.embedBatch(['chat query'], { cacheTtlSeconds: 3_600 });
    await service.embedBatch(['uncached'], { cacheTtlSeconds: 0 });
    await new Promise((resolve) => setImmediate(resolve));

    expect(redis.setJSON.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      30 * 24 * 60 * 60,
      3_600,
    ]);
  });

  it('does not report an aborted request as a provider failure', async () => {
    const { service, create } = setup();
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const controller = new AbortController();
    create.mockImplementation(async () => {
      controller.abort();
      throw new Error('Request was aborted.');
    });

    await expect(service.embedBatch(['hello'], { signal: controller.signal })).rejects.toThrow(
      'aborted',
    );
    expect(errorLog).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });
});
