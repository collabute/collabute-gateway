export const GRANT_DECISIONS = ['approved', 'rejected'] as const;

export type GrantDecision = (typeof GRANT_DECISIONS)[number];

export interface GrantDecisionMessage {
  subject: string;
  preview: string;
  heading: string;
  paragraphs: [string, ...string[]];
  /** Button shown after the first paragraph that activates the grant on a workspace. */
  claim?: { label: string; url: string; note: string };
  /** Promotion code shown after the claim button, for founders who check out directly. */
  code?: { value: string; note: string };
  signoff?: [string, string];
}

export function startupGrantDecisionMessage(input: {
  name: string;
  company: string;
  decision: GrantDecision;
  promotionCode?: string;
  claimUrl?: string;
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
        "If there's anything we can help with, just reply to this email. A real person on our team reads every one.",
      ],
      claim: input.claimUrl
        ? {
            label: 'Activate your grant',
            url: input.claimUrl,
            note: 'Sign in or create your account, and we add the grant to your workspace. When you choose a plan, your first 12 months are free.',
          }
        : undefined,
      code: input.promotionCode
        ? {
            value: input.promotionCode,
            note: input.claimUrl
              ? 'You can also enter this code at checkout. It works once and stays valid for a year.'
              : 'Enter this code at checkout when you choose a plan, and your first 12 months are on us. It works once and stays valid for a year.',
          }
        : undefined,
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
