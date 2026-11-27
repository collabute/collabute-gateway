import { z } from 'zod';

export const RECAP_MAX_RECIPIENTS = 20;
export const RECAP_MAX_MESSAGE_LENGTH = 20_000;

/** meeting-service's fallback when SHARE_BASE_URL is unset (ShareLinkService.buildShareUrl). */
const DEFAULT_SHARE_HOST = 'collabute.ai';

export const recapEmailSchema = z.object({
  to: z
    .array(z.string().trim().toLowerCase().pipe(z.email()))
    .min(1)
    .max(RECAP_MAX_RECIPIENTS)
    .transform((emails) => [...new Set(emails)]),
  message: z.string().trim().min(1).max(RECAP_MAX_MESSAGE_LENGTH),
  linkUrl: z.string().trim().max(2048).optional(),
});

export type RecapEmailInput = z.output<typeof recapEmailSchema>;

/**
 * Whether a link may go in an email sent from our domain. Only meeting share
 * links qualify: https, and either under SHARE_BASE_URL (the same variable
 * meeting-service builds share links from) or, when the gateway doesn't have
 * it, on collabute.ai or a subdomain of it.
 */
export function isAllowedRecapLink(value: string, shareBaseUrl?: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;

  const base = shareBaseUrl?.trim();
  if (base) {
    let baseUrl: URL;
    try {
      baseUrl = new URL(base);
    } catch {
      return false;
    }
    const prefix = baseUrl.pathname.replace(/\/+$/, '');
    return (
      baseUrl.protocol === 'https:' &&
      url.origin === baseUrl.origin &&
      url.pathname.startsWith(`${prefix}/`) &&
      url.pathname.length > prefix.length + 1
    );
  }

  // URL() lowercases the host and strips a default :443; anything else is refused.
  return (
    !url.port &&
    (url.hostname === DEFAULT_SHARE_HOST || url.hostname.endsWith(`.${DEFAULT_SHARE_HOST}`))
  );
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
