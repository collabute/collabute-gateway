import { startupGrantDecisionMessage } from './startup-grant-decision';

describe('startupGrantDecisionMessage', () => {
  it('congratulates an approved company with a claim link and its code', () => {
    const message = startupGrantDecisionMessage({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      decision: 'approved',
      promotionCode: 'ANALYTICALEN-1A2B3C',
      claimUrl: 'https://collabute.ai/startups/claim?token=abc',
    });

    expect(message.subject).toBe('Congratulations! Analytical Engines gets 12 months of Collabute free');
    expect(message.heading).toBe('Congratulations, Ada!');
    expect(message.paragraphs[0]).toContain('12 months of Collabute');
    expect(message.claim).toEqual(
      expect.objectContaining({
        label: 'Activate your grant',
        url: 'https://collabute.ai/startups/claim?token=abc',
      }),
    );
    expect(message.code?.value).toBe('ANALYTICALEN-1A2B3C');
    expect(message.code?.note).toContain('also enter this code at checkout');
    expect(message.signoff).toEqual(['Cheering you on,', 'The Collabute team']);
  });

  it('explains the code on its own when there is no claim link', () => {
    const message = startupGrantDecisionMessage({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      decision: 'approved',
      promotionCode: 'ANALYTICALEN-1A2B3C',
    });

    expect(message.claim).toBeUndefined();
    expect(message.code?.note).toContain('Enter this code at checkout');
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
