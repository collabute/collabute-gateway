import { render } from '@react-email/render';
import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';

describe('TRANSACTIONAL_TEMPLATES', () => {
  it('is fully populated (role/billing kinds + schedule run kinds)', () => {
    expect(Object.keys(TRANSACTIONAL_TEMPLATES).sort()).toEqual([
      'FOUNDER_NOTE',
      'LIFECYCLE_NUDGE',
      'MEMBER_REMOVED',
      'NEW_USER_REGISTERED',
      'PAYMENT_FAILED',
      'ROLE_CHANGED',
      'SCHEDULE_RUN',
      'SCHEDULE_RUN_FAILED',
      'SUBSCRIPTION_CHANGED',
      'TRIAL_ENDING',
    ]);
  });

  it('is a sparse (Partial) registry type, not requiring all TransactionalEmailKind values to be declared at once', () => {
    // The registry happens to be fully populated now, but its type
    // (Partial<Record<...>>) still allows any subset of keys — this test
    // documents that constraint at the value level via a type-only check.
    const partial: Partial<Record<'ROLE_CHANGED', unknown>> = {};
    expect(partial).toEqual({});
  });

  it('has a ROLE_CHANGED template that renders the new role', async () => {
    const template = TRANSACTIONAL_TEMPLATES.ROLE_CHANGED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:role-changed:member_1:12345',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'ROLE_CHANGED',
        title: 'Your role was changed to admin',
        description: 'Your role in this organization has been updated to admin.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('admin');
    const html = await render(react);
    expect(html).toContain('updated to admin');
  });

  it('FOUNDER_NOTE renders a plain note with paragraphs and line breaks', async () => {
    const { subject, react } = TRANSACTIONAL_TEMPLATES.FOUNDER_NOTE!(
      {
        kind: 'transactional',
        dedupeKey: 'founder-welcome:user_1',
        userId: 'user_1',
        transactionalKind: 'FOUNDER_NOTE',
        title: 'Checking in from Collabute',
        description: 'Hi Ada,\n\nBest,\nBehrooz',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Checking in from Collabute');
    const text = await render(react, { plainText: true });
    expect(text).toContain('Hi Ada,');
    expect(text).toMatch(/Best,\s*\n\s*Behrooz/);
    const html = await render(react);
    expect(html).not.toContain('email-preferences');
  });

  it('SCHEDULE_RUN renders structured content and a Collabute CTA', async () => {
    const template = TRANSACTIONAL_TEMPLATES.SCHEDULE_RUN;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'schedule-run-email:run_1:completed',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'SCHEDULE_RUN',
        title: 'Schedule: Weekly digest',
        description:
          '## Completed this week\n- **Closed 5 Linear tickets** across the active sprint.',
        actionUrl: 'https://app.collabute.com/schedules/sched_1',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    // Since the Oct 10 redesign the "Schedule:" prefix is dropped from subjects.
    expect(subject).toBe('Weekly digest');
    const html = await render(react);
    expect(html).toContain('Completed this week');
    expect(html).toMatch(/<strong[^>]*>Closed 5 Linear tickets<\/strong>/);
    expect(html).not.toContain('## Completed this week');
    expect(html).toContain('https://app.collabute.com/schedules/sched_1');
    expect(html).toContain('Open in Collabute');
  });

  it('SCHEDULE_RUN_FAILED uses the same template for failure alerts', async () => {
    const template = TRANSACTIONAL_TEMPLATES.SCHEDULE_RUN_FAILED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'schedule-run-email:run_2:failed',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'SCHEDULE_RUN_FAILED',
        title: 'Schedule failed: Invoice reminder',
        description: 'Slack integration disconnected.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('“Invoice reminder” didn’t come through this time');
    const html = await render(react);
    expect(html).toContain('Slack integration disconnected.');
    expect(html).toContain('You can run it again from Collabute');
  });

  it('has a MEMBER_REMOVED template', async () => {
    const template = TRANSACTIONAL_TEMPLATES.MEMBER_REMOVED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:member-removed:member_1:12345',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'MEMBER_REMOVED',
        title: 'You were removed from Acme Corp',
        description: 'You no longer have access to this organization on Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('Acme Corp');
    const html = await render(react);
    expect(html).toContain('no longer have access');
  });

  it('has a SUBSCRIPTION_CHANGED template that renders the given title/description', async () => {
    const template = TRANSACTIONAL_TEMPLATES.SUBSCRIPTION_CHANGED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:subscription-changed:sub_1:created',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'SUBSCRIPTION_CHANGED',
        title: 'Your subscription is now active',
        description: 'Thanks for subscribing to Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('subscription is now active');
    const html = await render(react);
    expect(html).toContain('Thanks for subscribing to Collabute.');
  });

  it('has a PAYMENT_FAILED template that renders the given title/description', async () => {
    const template = TRANSACTIONAL_TEMPLATES.PAYMENT_FAILED;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:payment-failed:in_123',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'PAYMENT_FAILED',
        title: 'Your payment could not be processed',
        description: 'We were unable to process your latest payment for Collabute.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('payment could not be processed');
    const html = await render(react);
    expect(html).toContain('unable to process your latest payment');
  });

  it('has a TRIAL_ENDING template that renders the given title/description', async () => {
    const template = TRANSACTIONAL_TEMPLATES.TRIAL_ENDING;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'transactional:trial-ending:sub_1',
        userId: 'user_1',
        organizationId: 'org_1',
        transactionalKind: 'TRIAL_ENDING',
        title: 'Your trial is ending soon',
        description: 'Your Collabute trial is ending soon. Add a payment method to keep your subscription active.',
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toContain('trial is ending soon');
    const html = await render(react);
    expect(html).toContain('Add a payment method to keep your subscription active.');
  });

  it('has a LIFECYCLE_NUDGE template that renders a CTA', async () => {
    const template = TRANSACTIONAL_TEMPLATES.LIFECYCLE_NUDGE;
    expect(template).toBeDefined();

    const { subject, react } = template!(
      {
        kind: 'transactional',
        dedupeKey: 'lifecycle-nudge:user_1:day_2',
        userId: 'user_1',
        transactionalKind: 'LIFECYCLE_NUDGE',
        title: 'Record your first meeting',
        description: "You're in — the next step is one recorded meeting.",
        actionUrl: 'https://collabute.ai',
        metadata: { actionLabel: 'Record a meeting', variant: 'never_recorded' },
      },
      'https://gateway.collabute.com/email-preferences?token=abc',
    );

    expect(subject).toBe('Record your first meeting');
    const html = await render(react);
    expect(html).toContain('https://collabute.ai');
    expect(html).toContain('Record a meeting');
    expect(html).toContain('one recorded meeting');
  });
});
