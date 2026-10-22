import { parseCronTasks } from './cron-tasks';

describe('parseCronTasks', () => {
  it('treats the legacy morning-briefings task as the complete briefing pipeline', () => {
    expect(parseCronTasks('morning-briefings')).toEqual([
      'proactive-decks',
      'daily-briefings',
      'dispatch-due-schedules',
    ]);
  });

  it('deduplicates explicit tasks and ignores unknown values', () => {
    expect(parseCronTasks('proactive-decks,daily-briefings,proactive-decks,unknown')).toEqual([
      'proactive-decks',
      'daily-briefings',
      'dispatch-due-schedules',
    ]);
  });

  it('always includes schedule dispatch even when the configured list omits it', () => {
    expect(
      parseCronTasks('proactive-decks,daily-briefings,oauth-health-check'),
    ).toEqual([
      'proactive-decks',
      'daily-briefings',
      'oauth-health-check',
      'dispatch-due-schedules',
    ]);
  });

  it('includes schedule dispatch when COLLABUTE_CRON_TASKS is unset', () => {
    expect(parseCronTasks(undefined)).toEqual([
      'proactive-decks',
      'daily-briefings',
      'dispatch-due-schedules',
    ]);
  });

  it('omits schedule dispatch only when explicitly skipped', () => {
    expect(
      parseCronTasks('proactive-decks,daily-briefings,skip-dispatch-due-schedules'),
    ).toEqual(['proactive-decks', 'daily-briefings']);
  });
});
