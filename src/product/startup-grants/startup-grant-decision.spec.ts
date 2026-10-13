import { startupGrantDecisionMessage } from './startup-grant-decision';

describe('startupGrantDecisionMessage', () => {
  it('congratulates an approved company and shows its code', () => {
    const message = startupGrantDecisionMessage({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      decision: 'approved',
      promotionCode: 'ANALYTICALEN-1A2B3C',
    });

    expect(message.subject).toBe('Congratulations! Analytical Engines gets 12 months of Collabute free');
    expect(message.heading).toBe('Congratulations, Ada!');
    expect(message.paragraphs[0]).toContain('12 months of Collabute');
    expect(message.code).toBe('ANALYTICALEN-1A2B3C');
    expect(message.paragraphs[1]).toContain('at checkout');
    expect(message.signoff).toEqual(['Cheering you on,', 'The Collabute team']);
  });

  it('tells a rejected company the grant was not awarded', () => {
    const message = startupGrantDecisionMessage({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      decision: 'rejected',
    });

    expect(message.subject).toBe('Analytical Engines was not awarded the startup credit');
    expect(message.paragraphs[0]).toBe('Ada Lovelace, we reviewed Analytical Engines.');
    expect(message.paragraphs[1]).toBe('The grant was not awarded.');
  });
});
