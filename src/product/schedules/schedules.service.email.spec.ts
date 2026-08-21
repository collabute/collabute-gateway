import { SchedulesService } from './schedules.service';

describe('SchedulesService.deliverRunEmail', () => {
  const emailService = {
    sendTransactional: jest.fn().mockResolvedValue(undefined),
  };

  const service = new SchedulesService(
    {} as never,
    {} as never,
    emailService as never,
  );

  beforeEach(() => {
    emailService.sendTransactional.mockClear();
    delete process.env.APP_URL;
    delete process.env.FRONTEND_URL;
  });

  it('emits SCHEDULE_RUN transactional email with dedupe key', async () => {
    process.env.APP_URL = 'https://app.collabute.com';

    await service.deliverRunEmail({
      userId: 'user_1',
      organizationId: 'org_1',
      scheduleId: 'sched_1',
      runId: 'run_1',
      status: 'completed',
      title: 'Schedule: Weekly digest',
      description: 'x'.repeat(3000),
    });

    expect(emailService.sendTransactional).toHaveBeenCalledTimes(1);
    const call = emailService.sendTransactional.mock.calls[0][0];
    expect(call.transactionalKind).toBe('SCHEDULE_RUN');
    expect(call.dedupeKey).toBe('schedule-run-email:run_1:completed');
    expect(call.actionUrl).toBe('https://app.collabute.com/schedules/sched_1');
    expect(call.description).toHaveLength(2000);
  });

  it('emits SCHEDULE_RUN_FAILED for failed runs', async () => {
    await service.deliverRunEmail({
      userId: 'user_1',
      organizationId: 'org_1',
      scheduleId: 'sched_1',
      runId: 'run_2',
      status: 'failed',
      title: 'Schedule failed: Invoice reminder',
      description: 'error',
    });

    const call = emailService.sendTransactional.mock.calls[0][0];
    expect(call.transactionalKind).toBe('SCHEDULE_RUN_FAILED');
    expect(call.dedupeKey).toBe('schedule-run-email:run_2:failed');
    expect(call.actionUrl).toBeUndefined();
  });
});
