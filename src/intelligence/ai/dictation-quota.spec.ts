import { countDictationWords, decideDictationAllowance } from './dictation-quota';

describe('dictation quota', () => {
  it('counts finished words and ignores blank speech', () => {
    expect(countDictationWords('  Ship the notes today. ')).toBe(4);
    expect(countDictationWords('   ')).toBe(0);
  });

  it('lets a free user start under 2,000 words', () => {
    expect(
      decideDictationAllowance({ tier: 'free', paymentBlocked: false, wordsUsed: 1_999 }),
    ).toMatchObject({ allowed: true, limited: true, used: 1_999, limit: 2_000 });
  });

  it('blocks the next take once a free user reaches 2,000 words', () => {
    expect(
      decideDictationAllowance({ tier: 'free', paymentBlocked: false, wordsUsed: 2_000 }),
    ).toMatchObject({ allowed: false, reason: 'DICTATION_QUOTA_EXCEEDED' });
  });

  it('leaves Teams and Business unlimited', () => {
    expect(
      decideDictationAllowance({ tier: 'small_teams', paymentBlocked: false, wordsUsed: 9_000 }),
    ).toEqual({ allowed: true, limited: false, used: 0, limit: null });
    expect(
      decideDictationAllowance({ tier: 'big_teams', paymentBlocked: false, wordsUsed: 9_000 }),
    ).toEqual({ allowed: true, limited: false, used: 0, limit: null });
  });

  it('blocks dictation when workspace billing is past due', () => {
    expect(
      decideDictationAllowance({ tier: 'small_teams', paymentBlocked: true, wordsUsed: 0 }),
    ).toMatchObject({ allowed: false, reason: 'PAST_DUE' });
  });
});
