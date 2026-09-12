import { render } from '@react-email/render';
import { ScheduleRunEmail } from './schedule-run';

describe('ScheduleRunEmail', () => {
  it('renders Markdown output as structured email content', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Schedule: Daily organizational attention brief',
        description: [
          '# Daily organizational attention brief',
          '**For Behrooz — September 12, 2026**',
          '',
          '## Highest-priority attention',
          '- **No unowned work identified.** The backlog is healthy.',
          '',
          '## Decisions or follow-ups',
          'No blockers were surfaced.',
        ].join('\n'),
        actionUrl: 'https://app.collabute.com/schedules/sched_1',
      }),
    );

    expect(html).toContain('Daily organizational attention brief');
    expect(html).toContain('<strong>For Behrooz — September 12, 2026</strong>');
    expect(html).toContain('Highest-priority attention');
    expect(html).toContain('No unowned work identified.');
    expect(html).toContain('Brief ready');
    expect(html).toContain('View in Collabute');
    expect(html).not.toContain('## Highest-priority attention');
    expect(html).not.toContain('# Daily organizational attention brief');
  });

  it('escapes HTML embedded in schedule output', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Schedule: Daily brief',
        description: '<script>alert("unsafe")</script>',
      }),
    );

    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('renders failed runs with a failure state and fallback copy', async () => {
    const html = await render(
      ScheduleRunEmail({
        heading: 'Schedule failed: Daily brief',
        failed: true,
      }),
    );

    expect(html).toContain('Daily brief');
    expect(html).toContain('Run failed');
    expect(html).toContain('did not complete');
  });
});
