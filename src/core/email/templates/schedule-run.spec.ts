import { render } from '@react-email/render';
import { ScheduleRunEmail, scheduleRunSubject } from './schedule-run';

describe('ScheduleRunEmail', () => {
  it('renders the agent headline as a letter, without status chrome', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Two things need you before Monday',
        scheduleName: 'Daily brief',
        timezone: 'America/Los_Angeles',
        sentAt: '2026-10-10T16:00:00.000Z',
        description: [
          'Morning, Behrooz. **Maya is blocked on the pricing page** until you sign off.',
          '',
          '## Worth a look',
          '- **Onboarding revamp** has no owner since Tuesday.',
          '- See [the thread](https://linear.app/collabute/issue/COL-1).',
        ].join('\n'),
        actionUrl: 'https://app.collabute.com/schedules/sched_1',
      }),
    );

    expect(html).toContain('Two things need you before Monday');
    expect(html).toContain('Daily brief · Saturday, October 10');
    expect(html).toMatch(/<strong[^>]*>Maya is blocked on the pricing page<\/strong>/);
    expect(html).toContain('href="https://linear.app/collabute/issue/COL-1"');
    expect(html).toContain('Open in Collabute');
    expect(html).not.toContain('Brief ready');
    expect(html).not.toContain('## Worth a look');
  });

  it('sets the turn of the headline in italic, like the landing hero', async () => {
    const html = await render(
      ScheduleRunEmail({ heading: 'Quiet Saturday — nothing is slipping', description: 'Morning.' }),
    );

    expect(html).toContain('Quiet Saturday<br/><em');
    expect(html).toContain('nothing is slipping</em>');
    expect(html).toContain('https://collabute.ai/assets/about-hero.jpg');
  });

  it('drops the legacy "Schedule:" prefix from subjects', () => {
    expect(scheduleRunSubject({ heading: 'Schedule: Daily brief' })).toBe('Daily brief');
    expect(scheduleRunSubject({ heading: 'Quiet day, nothing is slipping' })).toBe(
      'Quiet day, nothing is slipping',
    );
  });

  it('escapes HTML embedded in schedule output', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Daily brief',
        description: '<script>alert("unsafe")</script>',
      }),
    );

    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('explains failed recurring runs without leaking internals', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Schedule failed: Daily brief',
        scheduleName: 'Daily brief',
        description: "This run didn't finish. Try running it again.",
        recurring: true,
        failed: true,
      }),
    );

    expect(
      scheduleRunSubject({ heading: 'Schedule failed: Daily brief', failed: true, scheduleName: 'Daily brief' }),
    ).toBe('“Daily brief” didn’t come through this time');
    expect(html).toContain('try again at the next scheduled time');
  });
});
