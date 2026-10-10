import { createImplementationStatusPollWorkflow } from './implementation-status-poll.workflow';

describe('createImplementationStatusPollWorkflow', () => {
  it('polls active runs twice, then re-checks open pull requests', async () => {
    const pollActiveRuns = jest
      .fn()
      .mockResolvedValueOnce({ polled: 2, becameReady: 1 })
      .mockResolvedValueOnce({ polled: 1, becameReady: 0 });
    const refreshStale = jest.fn().mockResolvedValue({ checked: 3, settled: 1 });
    const fn = createImplementationStatusPollWorkflow({
      statusService: { pollActiveRuns } as never,
      pullRequests: { refreshStale } as never,
    });
    const step = {
      run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()),
      sleep: jest.fn().mockResolvedValue(undefined),
    };

    const result = await (
      fn as unknown as { fn: (args: unknown) => Promise<unknown> }
    ).fn({ step });

    expect(step.sleep).toHaveBeenCalledWith('wait-30s', '30s');
    expect(pollActiveRuns).toHaveBeenCalledTimes(2);
    expect(refreshStale).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      first: { polled: 2, becameReady: 1 },
      second: { polled: 1, becameReady: 0 },
      pullRequests: { checked: 3, settled: 1 },
    });
  });
});
