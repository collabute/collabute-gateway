import { render } from '@react-email/render';
import { EMAIL_TEMPLATES } from './email-templates.registry';

describe('EMAIL_TEMPLATES registry', () => {
  it('has a TRANSCRIPT_READY template that renders the meeting title and action link', async () => {
    const template = EMAIL_TEMPLATES.TRANSCRIPT_READY;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TRANSCRIPT_READY',
        category: 'MEETING_SUMMARY',
        title: 'Weekly sync',
        description: 'Your transcript is ready to review.',
        actionUrl: 'https://app.collabute.com/meetings/meeting_1',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Weekly sync');

    const html = await render(react);
    expect(html).toContain('Weekly sync');
    expect(html).toContain('https://app.collabute.com/meetings/meeting_1');
  });

  it('has a MEETING_COMPLETED template that renders the meeting title and action link', async () => {
    const template = EMAIL_TEMPLATES.MEETING_COMPLETED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'MEETING_COMPLETED',
        category: 'MEETING_SUMMARY',
        title: 'Weekly sync',
        description: 'Your meeting has wrapped up.',
        actionUrl: 'https://collabute.com/share/abc123',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Weekly sync');
    const html = await render(react);
    expect(html).toContain('Weekly sync');
    expect(html).toContain('https://collabute.com/share/abc123');
  });

  it('has a MEETING_STARTING_SOON template with no action button (per design decision — no share link exists pre-meeting)', async () => {
    const template = EMAIL_TEMPLATES.MEETING_STARTING_SOON;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'MEETING_STARTING_SOON',
        category: 'MEETING_SUMMARY',
        title: '10 min until: Weekly sync',
        description: 'Starts at 2:00:00 PM',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Weekly sync');
    const html = await render(react);
    expect(html).toContain('Starts at 2:00:00 PM');
    // BaseLayout always renders exactly one link — the preference-center
    // footer link. This template must not add a second (a CTA button),
    // since no share link exists before the meeting happens.
    const linkCount = (html.match(/<a href/g) ?? []).length;
    expect(linkCount).toBe(1);
  });

  it('has no template registered for a type without one yet', () => {
    expect(EMAIL_TEMPLATES.TASK_UPDATED).toBeUndefined();
  });
});
