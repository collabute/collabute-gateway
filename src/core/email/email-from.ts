export const DEFAULT_EMAIL_FROM_NAME = 'Collabute AI';

const ANGLE_ADDR = /<([^>]+)>/;

/**
 * Resend / RFC 5322 From header. Mail clients show the display name, not
 * the local-part — a bare `team@…` address renders as "team".
 */
export function formatEmailFromHeader(
  fromAddress: string | undefined,
  fromName: string | undefined = DEFAULT_EMAIL_FROM_NAME,
): string {
  const name = fromName?.trim() || DEFAULT_EMAIL_FROM_NAME;
  const address = fromAddress?.trim() ?? '';
  if (!address) {
    return name;
  }
  const extracted = ANGLE_ADDR.exec(address)?.[1]?.trim();
  const email = extracted && extracted.includes('@') ? extracted : address;
  return `${name} <${email}>`;
}
