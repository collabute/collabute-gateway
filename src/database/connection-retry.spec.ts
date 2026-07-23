import { retryTransientConnection } from '../../scripts/connection-retry';

describe('retryTransientConnection', () => {
  it('retries transient connection failures with bounded backoff', async () => {
    const operation = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('connect ETIMEDOUT'))
      .mockRejectedValueOnce(new Error('connect ENETUNREACH'))
      .mockResolvedValueOnce('connected');
    const sleep = jest.fn().mockResolvedValue(undefined);

    await expect(
      retryTransientConnection(operation, {
        maxAttempts: 4,
        initialDelayMs: 1_000,
        sleep,
      }),
    ).resolves.toBe('connected');

    expect(operation).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 1_000);
    expect(sleep).toHaveBeenNthCalledWith(2, 2_000);
  });

  it('does not retry non-connection failures', async () => {
    const operation = jest.fn().mockRejectedValue(new Error('migration checksum mismatch'));
    const sleep = jest.fn().mockResolvedValue(undefined);

    await expect(
      retryTransientConnection(operation, {
        maxAttempts: 4,
        initialDelayMs: 1_000,
        sleep,
      }),
    ).rejects.toThrow('migration checksum mismatch');

    expect(operation).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
