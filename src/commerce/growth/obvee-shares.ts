import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export const OBVEE_SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{21}$/;
/** Shared bodies are capped so a share link can't serve a huge page. */
export const OBVEE_SHARE_MAX_BODY = 20_000;

export const createObveeShareSchema = z.object({
  kind: z.enum(['answer', 'task']),
  sourceId: z.string().min(1).max(64),
});

export type CreateObveeShareInput = z.infer<typeof createObveeShareSchema>;

export function newShareToken(): string {
  return randomBytes(16).toString('base64url').slice(0, 21);
}

/** One line for the page title: the first line of the ask, trimmed. */
export function shareTitle(text: string, fallback: string): string {
  const line = text.split('\n').find((part) => part.trim())?.trim() ?? '';
  if (!line) return fallback;
  return line.length > 90 ? `${line.slice(0, 87).trimEnd()}…` : line;
}

export function clipBody(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > OBVEE_SHARE_MAX_BODY
    ? `${trimmed.slice(0, OBVEE_SHARE_MAX_BODY).trimEnd()}\n\n…`
    : trimmed;
}

export interface PublicObveeShare {
  kind: 'answer' | 'task';
  title: string;
  ask: string | null;
  body: string;
  authorName: string | null;
  /** The sharer's referral code, so "Try Collabute" credits them. */
  referralCode: string | null;
  createdAt: string;
}
