import { render } from '@react-email/render';
import type { UserNotificationType } from '@/database/schema';
import { EMAIL_TEMPLATES } from './email-templates.registry';
import { BRAND_URL } from './templates/brand-tokens';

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
    // Only BaseLayout's footer links (preference center, brand): this
    // template must not add a CTA, since no share link exists before the
    // meeting happens.
    const hrefs = [...html.matchAll(/<a href="([^"]*)"/g)].map((match) => match[1]);
    expect(hrefs.sort()).toEqual(
      [BRAND_URL, 'https://gateway.collabute.com/email-preferences?token=abc'].sort(),
    );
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

  it('has no template registered for SYNC_COMPLETED (intentionally unregistered — digest-only type)', () => {
    expect(EMAIL_TEMPLATES.SYNC_COMPLETED).toBeUndefined();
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

  it('has an INTEGRATION_CONNECTED template that renders the connected integration name', async () => {
    const template = EMAIL_TEMPLATES.INTEGRATION_CONNECTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_CONNECTED',
        category: 'INTEGRATIONS',
        title: 'Google Calendar connected',
        description: 'Your Google account is now connected to Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Google Calendar connected');
    const html = await render(react);
    expect(html).toContain('Google Calendar connected');
    expect(html).toContain('Your Google account is now connected to Collabute.');
  });

  it('has an INTEGRATION_DISCONNECTED template that renders the disconnected integration name', async () => {
    const template = EMAIL_TEMPLATES.INTEGRATION_DISCONNECTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'user_1',
        organizationId: 'org_1',
        type: 'INTEGRATION_DISCONNECTED',
        category: 'INTEGRATIONS',
        title: 'Notion disconnected',
        description: 'Your Notion account was disconnected from Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Notion disconnected');
    const html = await render(react);
    expect(html).toContain('Notion disconnected');
    expect(html).toContain('Your Notion account was disconnected from Collabute.');
  });

  it('renders an actionable billing CTA for upgrade requests', async () => {
    const template = EMAIL_TEMPLATES.UPGRADE_REQUESTED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        userId: 'admin-1',
        organizationId: 'org-1',
        type: 'UPGRADE_REQUESTED',
        title: 'Mup requested a plan upgrade',
        description: 'Mup asked to upgrade this workspace to Teams.',
        actionUrl: 'https://app.collabute.com/app/settings#billing',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Mup requested a plan upgrade');
    const html = await render(react);
    expect(html).toContain('Review billing');
    expect(html).toContain('https://app.collabute.com/app/settings#billing');
  });
});
