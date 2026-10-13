export const GRANT_DECISIONS = ['approved', 'rejected'] as const;

export type GrantDecision = (typeof GRANT_DECISIONS)[number];

export interface GrantDecisionMessage {
  subject: string;
  preview: string;
  heading: string;
  paragraphs: [string, ...string[]];
  signoff?: [string, string];
}

export function startupGrantDecisionMessage(input: {
  name: string;
  company: string;
  decision: GrantDecision;
}): GrantDecisionMessage {
  const name = input.name.trim();
  const company = input.company.trim();
  const firstName = name.split(/\s+/)[0] || name;

  if (input.decision === 'approved') {
    return {
      subject: `Congratulations! ${company} received the $10,000 startup credit`,
      preview: `Welcome to the Collabute startup program, ${firstName}.`,
      heading: `Congratulations, ${firstName}!`,
      paragraphs: [
        `We loved reading about ${company}, and we're thrilled to tell you it received the $10,000 startup credit. Welcome to the Collabute startup program.`,
        "The credit covers your invoices for the next 18 months, so you won't pay a thing until it runs out.",
        "If there's anything we can help with, just reply to this email. A real person on our team reads every one.",
      ],
      signoff: ['Cheering you on,', 'The Collabute team'],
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
