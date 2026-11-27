import { z } from 'zod';

export const RECAP_MAX_RECIPIENTS = 20;
export const RECAP_MAX_MESSAGE_LENGTH = 20_000;

/** meeting-service's fallback when SHARE_BASE_URL is unset (ShareLinkService.buildShareUrl). */
export const DEFAULT_SHARE_BASE_URL = 'https://collabute.ai/share';

export const recapEmailSchema = z.object({
  to: z
    .array(z.string().trim().toLowerCase().pipe(z.email()))
    .min(1)
    .max(RECAP_MAX_RECIPIENTS)
    .transform((emails) => [...new Set(emails)]),
  message: z.string().trim().min(1).max(RECAP_MAX_MESSAGE_LENGTH),
  /** Add the meeting's active share link as the "Open meeting notes" button. */
  includeLink: z.boolean().optional().default(false),
});

export type RecapEmailInput = z.output<typeof recapEmailSchema>;

/** One short message for a body the schema refused, for the app to show as is. */
export function describeRecapEmailError(error: z.ZodError): string {
  const issue = error.issues[0];
  const field = issue?.path[0];
  if (field === 'to') {
    if (issue.code === 'too_big') return `Up to ${RECAP_MAX_RECIPIENTS} recipients per email.`;
    if (issue.code === 'too_small') return 'Add at least one recipient.';
    return 'One of the recipients is not a valid email address.';
  }
  if (field === 'message') {
    if (issue.code === 'too_big') {
      return `The recap is too long. Keep it under ${RECAP_MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters.`;
    }
    return 'Write a message to send.';
  }
  if (field === 'includeLink') return 'includeLink must be true or false.';
  return 'The recap email request is not valid.';
}

/** The same URL meeting-service's ShareLinkService.buildShareUrl returns. */
export function buildShareUrl(token: string, shareBaseUrl?: string): string {
  return `${shareBaseUrl || DEFAULT_SHARE_BASE_URL}/${token}`;
}

const DISPLAY_NAME_MAX = 64;

/**
 * `"Dana Reyes via Collabute" <team@collabute.ai>`. Quotes, angle brackets,
 * backslashes and line breaks are dropped from the sender's name so it can't
 * break out of the header; non-ASCII names use an RFC 2047 encoded word.
 */
export function recapFromHeader(senderName: string, fromAddress: string): string {
  const address = (/<([^>]+)>/.exec(fromAddress)?.[1] ?? fromAddress).trim();
  const name = senderName
    .replace(/[\r\n\t"\\<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DISPLAY_NAME_MAX)
    .trim();
  const displayName = `${name || 'Someone'} via Collabute`;
  if (/^[\x20-\x7e]*$/.test(displayName)) return `"${displayName}" <${address}>`;
  return `=?UTF-8?B?${Buffer.from(displayName, 'utf8').toString('base64')}?= <${address}>`;
}

/** Subject lines are one line. */
export function recapSubject(meetingTitle: string): string {
  return `Recap: ${meetingTitle.replace(/[\r\n]+/g, ' ').trim()}`.slice(0, 200);
}
