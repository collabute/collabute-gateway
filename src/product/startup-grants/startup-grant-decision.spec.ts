import { startupGrantDecisionMessage } from './startup-grant-decision';

describe('startupGrantDecisionMessage', () => {
  it('tells an approved company they received the credit', () => {
    const message = startupGrantDecisionMessage({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      decision: 'approved',
    });

    expect(message.subject).toBe(
      'Congratulations! Analytical Engines received the $10,000 startup credit',
    );
    expect(message.heading).toBe('Congratulations, Ada!');
    expect(message.paragraphs[0]).toContain('Analytical Engines');
    expect(message.paragraphs[0]).toContain('received the $10,000 startup credit');
    expect(message.paragraphs[1]).toContain('18 months');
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
