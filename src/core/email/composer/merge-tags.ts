export type MergeTagScope = 'all' | 'automation';

export interface MergeTagDefinition {
  tag: string;
  label: string;
  sample: string;
  scope: MergeTagScope;
}

export const MERGE_TAGS: MergeTagDefinition[] = [
  { tag: 'first_name', label: 'First name', sample: 'Sam', scope: 'all' },
  { tag: 'email', label: 'Email address', sample: 'sam@example.com', scope: 'all' },
  { tag: 'unsubscribe_url', label: 'Unsubscribe link', sample: 'https://api.collabute.ai/email-preferences?token=sample', scope: 'all' },
  { tag: 'preferences_url', label: 'Email preferences link', sample: 'https://api.collabute.ai/email-preferences?token=sample', scope: 'all' },
  { tag: 'company_address', label: 'Postal address', sample: '8th Green, STE R, Dover, DE 19901, United States', scope: 'all' },
  { tag: 'reply_to_email', label: 'Reply-To address', sample: 'behrooz@collabute.com', scope: 'all' },
  { tag: 'current_year', label: 'Current year', sample: String(new Date().getUTCFullYear()), scope: 'all' },
  { tag: 'app_url', label: 'App link', sample: 'https://collabute.ai/app', scope: 'automation' },
  { tag: 'plan_name', label: 'Plan name', sample: 'Pro', scope: 'automation' },
  { tag: 'trial_end_date', label: 'Trial end date', sample: 'December 2, 2026', scope: 'automation' },
  { tag: 'next_charge', label: 'Next charge', sample: '$29.00', scope: 'automation' },
  { tag: 'inviter_name', label: 'Inviter name', sample: 'Alex', scope: 'automation' },
  { tag: 'team_name', label: 'Team name', sample: 'Acme', scope: 'automation' },
  { tag: 'invite_url', label: 'Invite link', sample: 'https://collabute.ai/invite/sample', scope: 'automation' },
  { tag: 'integration_name', label: 'Integration name', sample: 'Linear', scope: 'automation' },
];

const KNOWN_TAGS = new Set(MERGE_TAGS.map((tag) => tag.tag));
const TAG_PATTERN = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:\|([^}]*))?\}\}/g;

export function sampleMergeValues(): Record<string, string> {
  return Object.fromEntries(MERGE_TAGS.map((tag) => [tag.tag, tag.sample]));
}

/** Tags in the content that the composer does not know, e.g. a typo or a Resend leftover. */
export function unknownMergeTags(...contents: Array<string | null | undefined>): string[] {
  const unknown = new Set<string>();
  for (const content of contents) {
    for (const match of (content ?? '').matchAll(TAG_PATTERN)) {
      if (!KNOWN_TAGS.has(match[1])) unknown.add(match[1]);
    }
  }
  return [...unknown].sort();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Fills {{tag}} and {{tag|fallback}}. A missing or blank value uses the
 * fallback, else an empty string. Values are HTML-escaped for HTML content.
 */
export function applyMergeTags(
  content: string,
  values: Record<string, string | null | undefined>,
  mode: 'html' | 'text',
): string {
  return content.replace(TAG_PATTERN, (_match, tag: string, fallback: string | undefined) => {
    const raw = values[tag]?.trim() ? (values[tag] as string).trim() : (fallback ?? '').trim();
    return mode === 'html' ? escapeHtml(raw) : raw;
  });
}
