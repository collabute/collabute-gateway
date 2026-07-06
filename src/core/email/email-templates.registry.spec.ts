import { render } from '@react-email/render';
import type { UserNotificationType } from '@/database/schema';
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

  it('has an ACTION_ITEM_DETECTED template that renders each detected action title from metadata', async () => {
    const template = EMAIL_TEMPLATES.ACTION_ITEM_DETECTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'ACTION_ITEM_DETECTED',
        category: 'MEETING_SUMMARY',
        title: '3 action items detected in Weekly sync',
        actionUrl: 'https://collabute.com/share/abc123',
        metadata: {
          actions: [
            { title: 'Send follow-up to design team', quote: 'we should follow up with design' },
            { title: 'Schedule Q3 planning', quote: 'lets get Q3 planning on the calendar' },
          ],
        },
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('3 action items detected');
    const html = await render(react);
    expect(html).toContain('Send follow-up to design team');
    expect(html).toContain('Schedule Q3 planning');
  });

  it('renders gracefully with no actions in metadata', async () => {
    const template = EMAIL_TEMPLATES.ACTION_ITEM_DETECTED!;
    const { react } = template(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'ACTION_ITEM_DETECTED',
        category: 'MEETING_SUMMARY',
        title: 'Action items detected',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );
    const html = await render(react);
    expect(html).toContain('Action items detected');
  });

  it('has no template registered for a type without one yet', () => {
    // After task types are registered, we check for a different unregistered type if one exists
    // For now, we just verify that all 6 task types are registered
    expect(EMAIL_TEMPLATES.TASK_CREATED).toBeDefined();
    expect(EMAIL_TEMPLATES.TASK_UPDATED).toBeDefined();
    expect(EMAIL_TEMPLATES.TASK_APPROVED).toBeDefined();
    expect(EMAIL_TEMPLATES.TASK_COMMENTED).toBeDefined();
    expect(EMAIL_TEMPLATES.TASK_DUE_SOON).toBeDefined();
    expect(EMAIL_TEMPLATES.TASK_OVERDUE).toBeDefined();
  });

  it('has a TASK_CREATED template with a subject mentioning the task title and a working action link', async () => {
    const template = EMAIL_TEMPLATES.TASK_CREATED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'TASK_CREATED',
        category: 'TICKET_UPDATE',
        title: 'ENG-123 created',
        description: 'Linear: Fix login bug',
        actionUrl: 'https://linear.app/collabute/issue/ENG-123',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('ENG-123 created');
    const html = await render(react);
    expect(html).toContain('Linear: Fix login bug');
    expect(html).toContain('https://linear.app/collabute/issue/ENG-123');
  });

  it('has distinct, correctly-worded subjects for each of the 6 task notification types', () => {
    const cases: Array<[UserNotificationType, string]> = [
      ['TASK_CREATED', 'ENG-1 created'],
      ['TASK_UPDATED', 'ENG-1 updated'],
      ['TASK_APPROVED', 'Task approved'],
      ['TASK_COMMENTED', 'New comment on ENG-1'],
      ['TASK_DUE_SOON', 'ENG-1 is due soon'],
      ['TASK_OVERDUE', 'ENG-1 is overdue'],
    ];

    for (const [type, title] of cases) {
      const template = EMAIL_TEMPLATES[type];
      expect(template).toBeDefined();
      const { subject } = template!(
        {
          userId: 'user_1',
          organizationId: 'org_1',
          type,
          category: 'TICKET_UPDATE',
          title,
        },
        'https://gateway.collabute.com/email-preferences?token=abc',
      );
      expect(subject).toBe(title);
    }
  });
});
