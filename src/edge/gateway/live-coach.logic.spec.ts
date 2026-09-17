import { isQuestionText, shouldOfferCoachFromNoul } from './live-coach.logic';

describe('live-coach.logic', () => {
  it('treats question marks and question prefixes as questions', () => {
    expect(isQuestionText('Sounds good.')).toBe(false);
    expect(isQuestionText('Can you send the deck?')).toBe(true);
    expect(isQuestionText('How should we price this')).toBe(true);
  });

  it('requires a strong yes before coaching', () => {
    expect(shouldOfferCoachFromNoul(0.5)).toBe(false);
    expect(shouldOfferCoachFromNoul(0.7)).toBe(true);
  });
});
