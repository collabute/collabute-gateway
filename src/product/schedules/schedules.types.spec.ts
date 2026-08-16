import { createScheduleSchema } from './schedules.types';

describe('createScheduleSchema', () => {
  const base = {
    kind: 'RECURRING' as const,
    name: 'Monday team brief',
    prompt: 'Write my Monday brief.',
    timezone: 'America/New_York',
    scheduleSpec: { type: 'cron' as const, expression: '0 9 * * 1' },
  };

  it('keeps routineId on create', () => {
    const parsed = createScheduleSchema.parse({
      ...base,
      context: { routineId: 'monday-team-brief' },
    });
    expect(parsed.context).toEqual({ routineId: 'monday-team-brief' });
  });

  it('strips unknown context keys but keeps known ones', () => {
    const parsed = createScheduleSchema.parse({
      ...base,
      context: {
        routineId: 'pre-meeting-brief',
        meetingId: 'mtg_1',
        extra: 'nope',
      },
    });
    expect(parsed.context).toEqual({
      routineId: 'pre-meeting-brief',
      meetingId: 'mtg_1',
    });
  });
});
