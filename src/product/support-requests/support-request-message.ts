import type { SupportRequestType } from './support-requests.types';

/** The team inbox. Notices go here, and replies copy and point back to it. */
export const SUPPORT_EMAIL = 'team@collabute.com';
/**
 * Sender for support replies. SES only sends From the verified collabute.ai
 * domain, so this differs from the collabute.com inbox above.
 */
export const SUPPORT_FROM_ADDRESS = 'team@collabute.ai';
export const SUPPORT_FROM_NAME = 'Collabute Team';

const TYPE_COPY: Record<SupportRequestType, { label: string; notice: string; reply: string }> = {
  support: {
    label: 'Support',
    notice: 'Support Request',
    reply: 'Your Collabute support request',
  },
  feedback: {
    label: 'Feedback',
    notice: 'Product Feedback',
    reply: 'Your feedback on Collabute',
  },
  enterprise: {
    label: 'Sales',
    notice: 'Enterprise Inquiry',
    reply: 'Your Collabute enterprise inquiry',
  },
  grant: {
    label: 'Startup grant',
    notice: 'Startup grant',
    reply: 'Your Collabute startup grant request',
  },
};

function copyFor(type: string) {
  return TYPE_COPY[type as SupportRequestType] ?? TYPE_COPY.support;
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(date);
}

/** The notice the team inbox gets when someone sends the contact form. */
export function supportNoticeMessage(input: {
  type: string;
  name: string;
  email: string;
  description: string;
  createdAt: Date;
  adminUrl: string;
}): { subject: string; text: string } {
  const copy = copyFor(input.type);
  return {
    subject: `[Collabute] ${copy.notice} - ${input.name}`,
    text: [
      `New ${copy.label.toLowerCase()} request from collabute.ai/support`,
      '',
      `Name: ${input.name}`,
      `Email: ${input.email}`,
      `Submitted: ${formatDate(input.createdAt)} UTC`,
      '',
      input.description,
      '',
      `Answer it from the admin page: ${input.adminUrl}`,
    ].join('\n'),
  };
}

/** The reply the requester gets from the team inbox, with their message quoted below. */
export function supportReplyMessage(input: {
  type: string;
  name: string;
  description: string;
  createdAt: Date;
  message: string;
}): { subject: string; text: string } {
  const quoted = input.description
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');

  return {
    subject: `Re: ${copyFor(input.type).reply}`,
    text: [
      input.message.trim(),
      '',
      '--',
      `Collabute · ${SUPPORT_EMAIL}`,
      '',
      `On ${formatDate(input.createdAt)} UTC, ${input.name} wrote:`,
      quoted,
    ].join('\n'),
  };
}
