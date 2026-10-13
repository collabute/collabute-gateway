export const GRANT_DECISIONS = ['approved', 'rejected'] as const;

export type GrantDecision = (typeof GRANT_DECISIONS)[number];

export interface GrantDecisionMessage {
  subject: string;
  preview: string;
  heading: string;
  paragraphs: [string, ...string[]];
  /** Promotion code shown after the first paragraph. */
  code?: string;
  signoff?: [string, string];
}

export function startupGrantDecisionMessage(input: {
  name: string;
  company: string;
  decision: GrantDecision;
  promotionCode?: string;
}): GrantDecisionMessage {
  const name = input.name.trim();
  const company = input.company.trim();
  const firstName = name.split(/\s+/)[0] || name;

  if (input.decision === 'approved') {
    return {
      subject: `Congratulations! ${company} gets 12 months of Collabute free`,
      preview: `Welcome to the Collabute startup program, ${firstName}.`,
      heading: `Congratulations, ${firstName}!`,
      paragraphs: [
        `We loved reading about ${company}, and we're thrilled to welcome you to the Collabute startup program. Your grant gives ${company} 12 months of Collabute, completely free.`,
        ...(input.promotionCode
          ? [
              'Enter this code at checkout when you choose a plan, and your first 12 months are on us. It works once and stays valid for a year.',
            ]
          : []),
        "If there's anything we can help with, just reply to this email. A real person on our team reads every one.",
      ],
      code: input.promotionCode,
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
