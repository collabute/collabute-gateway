import { decideDictationAllowance } from './dictation-quota';

describe('dictation allowance', () => {
  it('leaves dictation unlimited on every plan', () => {
    expect(decideDictationAllowance({ paymentBlocked: false })).toEqual({
      allowed: true,
      limited: false,
      used: 0,
      limit: null,
    });
  });

  it('blocks dictation when workspace billing is past due', () => {
    expect(decideDictationAllowance({ paymentBlocked: true })).toMatchObject({
      allowed: false,
      reason: 'PAST_DUE',
    });
  });
});
