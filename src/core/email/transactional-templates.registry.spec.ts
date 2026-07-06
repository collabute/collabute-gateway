import { render } from '@react-email/render';
import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';

describe('TRANSACTIONAL_TEMPLATES', () => {
  it('is populated incrementally by later tasks (ROLE_CHANGED and MEMBER_REMOVED in Task 2, SUBSCRIPTION_CHANGED/PAYMENT_FAILED/TRIAL_ENDING in Task 3)', () => {
    expect(Object.keys(TRANSACTIONAL_TEMPLATES).sort()).toEqual(['MEMBER_REMOVED', 'ROLE_CHANGED']);
  });

  it('is a sparse (Partial) registry, not requiring all TransactionalEmailKind values up front', () => {
    // Only a subset of TransactionalEmailKind values are registered so far
    // (SUBSCRIPTION_CHANGED/PAYMENT_FAILED/TRIAL_ENDING land in Task 3); the
    // type allows any subset of keys to be present. This test documents that
    // constraint at the value level.
    const keys = Object.keys(TRANSACTIONAL_TEMPLATES);
    expect(keys.length).toBeLessThan(5);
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
});
