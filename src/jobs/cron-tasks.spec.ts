import { parseCronTasks } from './cron-tasks';

describe('parseCronTasks', () => {
  it('treats the legacy morning-briefings task as the complete briefing pipeline', () => {
    expect(parseCronTasks('morning-briefings')).toEqual(['proactive-decks', 'daily-briefings']);
  });

  it('deduplicates explicit tasks and ignores unknown values', () => {
    expect(parseCronTasks('proactive-decks,daily-briefings,proactive-decks,unknown')).toEqual([
      'proactive-decks',
      'daily-briefings',
    ]);
  });
});
