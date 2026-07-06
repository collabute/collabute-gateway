import { TRANSACTIONAL_TEMPLATES } from './transactional-templates.registry';

describe('TRANSACTIONAL_TEMPLATES', () => {
  it('starts empty, to be populated incrementally by later tasks (ROLE_CHANGED and MEMBER_REMOVED in Task 2, SUBSCRIPTION_CHANGED/PAYMENT_FAILED/TRIAL_ENDING in Task 3)', () => {
    expect(TRANSACTIONAL_TEMPLATES).toEqual({});
  });

  it('is a sparse (Partial) registry, not requiring all TransactionalEmailKind values up front', () => {
    // No entries are registered yet; the type allows any subset of keys to be
    // present. This test documents that constraint at the value level.
    const keys = Object.keys(TRANSACTIONAL_TEMPLATES);
    expect(keys.length).toBe(0);
  });
});
