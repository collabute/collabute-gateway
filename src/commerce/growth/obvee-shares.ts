import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const OBVEE_SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{21}$/;
/** Shared bodies are capped so a share link can't serve a huge page. */
export const OBVEE_SHARE_MAX_BODY = 20_000;

/**
 * An answer is named by its chat (conversation id) and the text the app shows,
 * since the app never learns the server's message ids. The server matches that
 * text to one of the user's own saved answers and shares its copy, so a link
 * can only ever carry something Obvee really said to that user.
 */
export const createObveeShareSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('answer'),
    conversationId: z.string().min(1).max(128),
    text: z.string().min(1).max(OBVEE_SHARE_MAX_BODY * 2),
  }),
  z.object({
    kind: z.literal('task'),
    sourceId: z.string().min(1).max(64),
  }),
]);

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

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Same answer: equal once whitespace is ignored, or one is the start of the other (a cut-off render). */
export function sameAnswer(saved: string, shown: string): boolean {
  const a = normalize(saved);
  const b = normalize(shown);
  if (!a || !b) return false;
  if (a === b) return true;
  const prefix = Math.min(200, a.length, b.length);
  return prefix >= 40 && a.slice(0, prefix) === b.slice(0, prefix);
}

/** A stable id for an answer, since saved message ids change when a chat re-syncs. */
export function answerSourceId(conversationId: string, saved: string): string {
  return `${conversationId}:${createHash('sha256').update(normalize(saved)).digest('hex').slice(0, 16)}`;
}
