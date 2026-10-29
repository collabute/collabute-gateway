import { createHash } from 'node:crypto';

/** Memory names are kebab-case slugs: lowercase ASCII words joined by single dashes. */
export const MEMORY_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MEMORY_NAME_MAX_LENGTH = 80;
const DERIVED_NAME_MAX_LENGTH = 60;
const DERIVED_NAME_MAX_WORDS = 8;
export const MEMORY_TITLE_MAX_LENGTH = 120;
const DERIVED_TITLE_MAX_LENGTH = 80;
export const MEMORY_DESCRIPTION_MAX_LENGTH = 240;
const DERIVED_DESCRIPTION_MAX_LENGTH = 160;
const KEYWORD_QUERY_MAX_TERMS = 24;

/**
 * Text reduced to what makes two memories "the same": Unicode-normalized,
 * lowercased, punctuation dropped and whitespace collapsed. "The user prefers
 * dark mode." and "the user prefers  dark mode" normalize to the same string.
 */
export function normalizeMemoryText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** sha256 of the normalized text; equal fingerprints mean near-identical memories. */
export function memoryFingerprint(text: string): string {
  return createHash('sha256').update(normalizeMemoryText(text)).digest('hex');
}

/** Collapses all whitespace, including newlines, to single spaces. */
export function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxLength / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * A kebab-case slug from free text, at most eight words and 60 characters.
 * Text with no ASCII letters or digits (e.g. Japanese) falls back to
 * `memory-<fingerprint prefix>` so the name is still stable for that content.
 */
export function deriveMemoryName(text: string): string {
  const words = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, DERIVED_NAME_MAX_WORDS);

  let slug = '';
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > DERIVED_NAME_MAX_LENGTH) break;
    slug = next;
  }
  if (!slug && words[0]) slug = words[0].slice(0, DERIVED_NAME_MAX_LENGTH);
  return slug || `memory-${memoryFingerprint(text).slice(0, 8)}`;
}

/** The first sentence or line of the content, cut to 80 characters. */
export function deriveMemoryTitle(content: string): string {
  const firstLine =
    content
      .split('\n')
      .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean) ?? '';
  const sentence = firstLine.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? firstLine;
  return (
    truncate(singleLine(sentence).replace(/[.!?]+$/, ''), DERIVED_TITLE_MAX_LENGTH) || 'Memory'
  );
}

/** The content on one line, cut to 160 characters, for the memory index. */
export function deriveMemoryDescription(content: string): string {
  return truncate(singleLine(content.replace(/[#>*`]/g, ' ')), DERIVED_DESCRIPTION_MAX_LENGTH);
}

/**
 * A `websearch_to_tsquery` input that matches any word of the text. A chat
 * message passed as-is would AND every word together and almost never match,
 * so words are OR-ed. Returns null when the text has no searchable words.
 */
export function buildKeywordQuery(text: string | undefined | null): string | null {
  if (!text) return null;
  const terms = new Set<string>();
  for (const match of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}]{2,}/gu)) {
    const term = match[0];
    if (term === 'or' || term === 'and' || term === 'not') continue;
    terms.add(term);
    if (terms.size >= KEYWORD_QUERY_MAX_TERMS) break;
  }
  return terms.size > 0 ? [...terms].join(' or ') : null;
}

/** UTF-8 size of a string in bytes. */
export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}
