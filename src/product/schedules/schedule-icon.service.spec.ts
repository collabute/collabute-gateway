import { buildScheduleIconPrompt } from './schedule-icon.service';

describe('buildScheduleIconPrompt', () => {
  it('includes name, truncated purpose, and recurring teal tones', () => {
    const prompt = buildScheduleIconPrompt({
      name: 'Weekly sprint summary',
      prompt: 'Summarize Linear tickets closed this week and send a digest.',
      kind: 'RECURRING',
    });

    expect(prompt).toContain('Weekly sprint summary');
    expect(prompt).toContain('Summarize Linear tickets');
    expect(prompt).toContain('teal and cyan');
    expect(prompt).toContain('no text');
  });

  it('uses sky tones for one-shot schedules', () => {
    const prompt = buildScheduleIconPrompt({
      name: 'Invoice reminder',
      prompt: 'Remind me to send the invoice',
      kind: 'ONE_SHOT',
    });

    expect(prompt).toContain('sky and blue');
  });

  it('truncates long prompts to 200 chars', () => {
    const long = 'x'.repeat(300);
    const prompt = buildScheduleIconPrompt({
      name: 'Test',
      prompt: long,
      kind: 'ONE_SHOT',
    });

    expect(prompt).toContain('x'.repeat(200));
    expect(prompt).not.toContain('x'.repeat(201));
  });
});
