import { SemanticRankingStats, safeErrorSummary, withinBudget } from './user-memory.embedding';

describe('withinBudget', () => {
  afterEach(() => jest.useRealTimers());

  it('aborts the work and resolves null when time runs out', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    const onError = jest.fn();
    const onTimeout = jest.fn();

    const result = withinBudget(
      100,
      (s) => {
        signal = s;
        return new Promise<string>(() => undefined);
      },
      { onError, onTimeout },
    );
    await jest.advanceTimersByTimeAsync(100);

    await expect(result).resolves.toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('returns the result in time, and null after reporting a failure', async () => {
    const onError = jest.fn();
    await expect(withinBudget(1_000, async () => 'ok', { onError })).resolves.toBe('ok');
    await expect(
      withinBudget(
        1_000,
        async () => {
          throw new Error('boom');
        },
        { onError },
      ),
    ).resolves.toBeNull();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('safeErrorSummary', () => {
  it('summarizes a Drizzle query error by its driver error, without parameters', () => {
    const error = Object.assign(
      new Error('Failed query: select 1 - ("embedding" <=> $1::vector)\nparams: [0.111,0.222]'),
      {
        cause: Object.assign(
          new Error('invalid input syntax for type vector: "[0.111,0.222,0.333,0.444]"'),
          { code: '22P02' },
        ),
      },
    );

    const summary = safeErrorSummary(error);

    expect(summary).toBe('Error 22P02: invalid input syntax for type vector: "[…]"');
  });

  it('never prints a query error without a cause', () => {
    expect(safeErrorSummary(new Error('Failed query: select\nparams: [0.5,0.25]'))).toBe(
      'Failed query (parameters omitted)',
    );
  });

  it('elides long number lists and cuts long messages', () => {
    const summary = safeErrorSummary(
      new Error(`bad values 0.1, 0.2, 0.3, 0.4, 0.5 ${'x'.repeat(500)}`),
    );
    expect(summary).not.toContain('0.3');
    expect(summary.length).toBeLessThan(200);
  });
});

describe('SemanticRankingStats', () => {
  it('logs the counts at most every 10 minutes, then starts over', () => {
    let now = 0;
    const logger = { log: jest.fn() };
    const stats = new SemanticRankingStats(logger, () => now);

    stats.record('ranked');
    stats.record('timeout');
    now = 9 * 60_000;
    stats.record('ranked');
    expect(logger.log).not.toHaveBeenCalled();

    now = 10 * 60_000;
    stats.record('unavailable');
    expect(logger.log).toHaveBeenCalledWith(
      'Memory ranking by meaning over 10 min: ranked=2 timeout=1 failed=0 unavailable=1',
    );
    expect(stats.snapshot()).toEqual({ ranked: 0, timeout: 0, failed: 0, unavailable: 0 });
  });
});
