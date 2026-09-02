import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SchedulesService } from './schedules.service';

type Row = Record<string, unknown>;

/** Minimal fluent stand-in for drizzle's query builder: every call resolves to the queued rows. */
function createDbMock(results: Row[][]) {
  const queue = [...results];
  const chain: Record<string, jest.Mock> = {};
  const next = () => queue.shift() ?? [];
  for (const method of ['update', 'set', 'where', 'delete', 'select', 'from', 'limit']) {
    chain[method] = jest.fn(() => chain);
  }
  chain.returning = jest.fn(() => Promise.resolve(next()));
  // `select().from().where().limit()` awaits the chain itself.
  (chain as Record<string, unknown>).then = (resolve: (rows: Row[]) => void) =>
    resolve(next());
  return chain;
}

function createService(db: ReturnType<typeof createDbMock>) {
  return new SchedulesService({ db } as never, {} as never, {} as never);
}

describe('SchedulesService.reapStaleRuns', () => {
  it('fails abandoned pending runs and timed-out running runs', async () => {
    const db = createDbMock([[{ id: 'run_pending' }], [{ id: 'run_a' }, { id: 'run_b' }]]);
    const service = createService(db);

    const result = await service.reapStaleRuns(new Date('2026-09-02T16:18:00.000Z'));

    expect(result).toEqual({ pending: 1, running: 2 });
    expect(db.update).toHaveBeenCalledTimes(2);
    const [pendingPatch, runningPatch] = db.set.mock.calls.map((call) => call[0] as Row);
    expect(pendingPatch.status).toBe('failed');
    expect(String(pendingPatch.error)).toContain('never picked up');
    expect(runningPatch.status).toBe('failed');
    expect(String(runningPatch.error)).toContain('timed out');
  });

  it('reports zero without logging when nothing is stale', async () => {
    const db = createDbMock([[], []]);
    const service = createService(db);

    await expect(service.reapStaleRuns()).resolves.toEqual({ pending: 0, running: 0 });
  });
});

describe('SchedulesService.cancelRun', () => {
  const schedule = { id: 'sched_1', userId: 'user_1' };

  it('deletes a run that is still pending or running', async () => {
    const db = createDbMock([[schedule], [{ id: 'run_1' }]]);
    const service = createService(db);

    await expect(service.cancelRun('sched_1', 'run_1', 'user_1')).resolves.toBeUndefined();
    expect(db.delete).toHaveBeenCalledTimes(1);
  });

  it('refuses to remove a finished run', async () => {
    const db = createDbMock([[schedule], [], [{ status: 'completed' }]]);
    const service = createService(db);

    await expect(service.cancelRun('sched_1', 'run_1', 'user_1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('404s when the run does not belong to the schedule', async () => {
    const db = createDbMock([[schedule], [], []]);
    const service = createService(db);

    await expect(service.cancelRun('sched_1', 'run_x', 'user_1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('SchedulesService.markRunRunning', () => {
  it('only transitions pending runs and returns the existing row on retries', async () => {
    const running = { id: 'run_1', status: 'running', scheduledFor: new Date(), createdAt: new Date(), updatedAt: new Date(), steps: [] };
    const db = createDbMock([[], [running]]);
    const service = createService(db);

    const result = await service.markRunRunning('run_1');

    expect(result.status).toBe('running');
    expect(db.update).toHaveBeenCalledTimes(1);
  });
});
