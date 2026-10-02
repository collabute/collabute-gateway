export const GRANT_DECISIONS = ['approved', 'rejected'] as const;

export type GrantDecision = (typeof GRANT_DECISIONS)[number];

export interface GrantDecisionMessage {
  subject: string;
  preview: string;
  heading: string;
  paragraphs: [string, string];
}

export function startupGrantDecisionMessage(input: {
  name: string;
  company: string;
  decision: GrantDecision;
}): GrantDecisionMessage {
  const name = input.name.trim();
  const company = input.company.trim();

  if (input.decision === 'approved') {
    return {
      subject: `${company} received the $10,000 startup credit`,
      preview: `${company} has the grant.`,
      heading: "You're approved.",
      paragraphs: [
        `${name}, ${company} received the $10,000 startup credit.`,
        'It pays your invoices for 18 months. You are charged only after it runs out.',
      ],
    };
  }

  return {
    subject: `${company} was not awarded the startup credit`,
    preview: `We reviewed ${company}.`,
    heading: 'Not this round.',
    paragraphs: [
      `${name}, we reviewed ${company}.`,
      'The grant was not awarded.',
    ],
  };
}
