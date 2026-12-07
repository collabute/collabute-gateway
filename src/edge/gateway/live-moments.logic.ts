import { z } from 'zod';

export const LIVE_MOMENT_KINDS = [
  'your_action',
  'their_action',
  'decision',
  'date',
  'number',
  'question',
  'concern',
  'key_point',
] as const;

export type LiveMomentKind = (typeof LIVE_MOMENT_KINDS)[number];
export type LiveMomentsMode = 'moments' | 'recap';

export interface LiveMoment {
  kind: LiveMomentKind;
  title: string;
  speaker: string | null;
  quote: string;
}

export interface LiveMomentsResult {
  moments: LiveMoment[];
  recap: string[];
}

export interface LiveTranscriptLine {
  speaker: string;
  isUser: boolean;
  text: string;
}

export const LIVE_MOMENTS_MAX_TOTAL_TEXT_CHARS = 16_000;
export const LIVE_MOMENTS_MIN_CONFIDENCE = 0.8;
export const LIVE_MOMENTS_MAX_MOMENTS = 2;
export const LIVE_MOMENTS_TITLE_MAX_CHARS = 120;
export const LIVE_MOMENTS_RECAP_MAX_LINES = 3;
export const LIVE_MOMENTS_RECAP_LINE_MAX_CHARS = 200;
const QUOTE_MIN_NORMALIZED_CHARS = 3;
const QUOTE_MIN_OVERLAP_WORDS = 3;
const QUOTE_MIN_WORD_OVERLAP = 0.85;
/** Kinds whose quote carries a fact (a figure, a date) that a reworded quote could change. */
const CONTAINMENT_ONLY_KINDS: ReadonlySet<LiveMomentKind> = new Set(['date', 'number']);

export const liveMomentsBodySchema = z.object({
  meetingId: z.string().trim().min(1).max(160),
  mode: z.enum(['moments', 'recap']),
  lines: z
    .array(
      z.object({
        speaker: z.string().trim().min(1).max(80),
        isUser: z.boolean(),
        text: z.string().trim().min(1).max(1500),
      }),
    )
    .min(1)
    .max(150)
    .refine(
      (lines) =>
        lines.reduce((total, line) => total + line.text.length, 0) <=
        LIVE_MOMENTS_MAX_TOTAL_TEXT_CHARS,
      { message: `Total line text must be at most ${LIVE_MOMENTS_MAX_TOTAL_TEXT_CHARS} characters` },
    ),
  newFrom: z.number().int().min(0).default(0),
  alreadyShown: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
});

export type LiveMomentsBody = z.infer<typeof liveMomentsBodySchema>;

/** What the model returns in moments mode; post-filtered by {@link filterMoments}. */
export const liveMomentsModelSchema = z.object({
  moments: z.array(
    z.object({
      kind: z.enum(LIVE_MOMENT_KINDS),
      title: z.string(),
      speaker: z.string(),
      quote: z.string(),
      confidence: z.number(),
    }),
  ),
});

export type LiveMomentCandidate = z.infer<typeof liveMomentsModelSchema>['moments'][number];

/** What the model returns in recap mode; post-filtered by {@link cleanRecap}. */
export const liveRecapModelSchema = z.object({
  recap: z.array(z.string()),
});

export const LIVE_MOMENTS_SYSTEM_PROMPT = `You watch a live meeting transcript on behalf of one participant, the user (lines marked [you]). Flag only moments the user would want to remember or act on later.
Lines marked NEW are the only ones that may produce a moment. Earlier lines are context.

A moment must be one of:
- your_action: someone asks the user to do something concrete, or the user promises to do something concrete.
- their_action: another participant commits to doing something concrete.
- decision: the group settles on something.
- date: a specific deadline, date or time is set for something that matters.
- number: a specific figure that matters: price, budget, quantity, metric, target.
- question: someone asks the user a direct question that is still unanswered in the transcript so far.
- concern: someone raises a risk, blocker, objection or problem.
- key_point: a concrete fact the user would want written down: a requirement, a constraint, a name, a link.

Never flag greetings, small talk, audio or connection checks, filler, who is talking or listening, vague plans ("we should look into it"), hypotheticals, or anything already listed under "Already shown" (even reworded).
Most windows contain nothing worth flagging. An empty list is the normal answer.

For each moment:
- title: the note the user should keep, in the language the speakers use, at most 12 words, self-contained (who, what, when). Examples: "Sara sends the revised quote by Friday", "Budget capped at $40k", "Asked you: can we launch before March?".
- quote: copied verbatim from one NEW line.
- speaker: that line's speaker label.
- confidence: from 0 to 1. Skip anything below 0.8.
Return at most 2 moments.`;

export const LIVE_RECAP_SYSTEM_PROMPT = `The user looked away from a live meeting. Tell them what was said in these lines.
Return up to 3 lines, in the language the speakers use, each at most 16 words. Be concrete: names, numbers, decisions, asks, open questions. Lines marked [you] are the user; call them "you".
If nothing substantive was said, return an empty list.`;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * For matching only: NFKC, lowercase, combining marks and zero-width joiners
 * removed, Arabic ي/ك folded to Persian ی/ک, Persian and Arabic-Indic digits
 * folded to ASCII, other punctuation and symbols turned into spaces.
 */
export function normalizeForMatch(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{M}\u200C\u200D]/gu, '')
    .replace(/\u064A/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Clamps `newFrom` into the window so at least the last line is NEW. */
export function clampNewFrom(newFrom: number, lineCount: number): number {
  if (lineCount <= 0) return 0;
  return Math.min(Math.max(0, Math.floor(newFrom)), lineCount - 1);
}

function formatLine(line: LiveTranscriptLine): string {
  const you = line.isUser ? '[you] ' : '';
  return `${you}${collapseWhitespace(line.speaker)}: ${collapseWhitespace(line.text)}`;
}

export function buildMomentsUserPrompt(input: {
  lines: LiveTranscriptLine[];
  newFrom: number;
  alreadyShown: string[];
}): string {
  const newFrom = clampNewFrom(input.newFrom, input.lines.length);
  const sections: string[] = [];
  const shown = input.alreadyShown.map(collapseWhitespace).filter(Boolean);
  if (shown.length > 0) {
    sections.push(['Already shown:', ...shown.map((title) => `- ${title}`)].join('\n'));
  }
  const transcript = input.lines.map(
    (line, index) => `${index >= newFrom ? '[NEW]' : '[context]'} ${formatLine(line)}`,
  );
  sections.push(['Transcript:', ...transcript].join('\n'));
  return sections.join('\n\n');
}

export function buildRecapUserPrompt(lines: LiveTranscriptLine[]): string {
  return ['Transcript:', ...lines.map(formatLine)].join('\n');
}

function cutTo(value: string, max: number): string {
  return value.length > max ? value.slice(0, max).trimEnd() : value;
}

const hasDigit = (token: string): boolean => /\p{N}/u.test(token);

/**
 * Index of the NEW line the quote comes from, or -1. A quote matches when it
 * appears in the line as whole words; otherwise (unless `containmentOnly`) when
 * it has at least 3 words and 85% of them are in one line. Either way every
 * token with a digit must be in that line, so a reworded figure never passes.
 */
export function matchQuoteToNewLine(
  quote: string,
  newLines: string[],
  options: { containmentOnly?: boolean } = {},
): number {
  const normalizedQuote = normalizeForMatch(quote);
  if (normalizedQuote.length < QUOTE_MIN_NORMALIZED_CHARS) return -1;
  const quoteWords = normalizedQuote.split(' ');
  const digitWords = quoteWords.filter(hasDigit);

  const normalizedLines = newLines.map(normalizeForMatch);
  const lineWords = normalizedLines.map((line) => new Set(line.split(' ')));
  const hasDigitsOf = (index: number) => digitWords.every((word) => lineWords[index].has(word));

  const contained = normalizedLines.findIndex(
    (line, index) => ` ${line} `.includes(` ${normalizedQuote} `) && hasDigitsOf(index),
  );
  if (contained >= 0 || options.containmentOnly) return contained;
  if (quoteWords.length < QUOTE_MIN_OVERLAP_WORDS) return -1;

  return lineWords.findIndex((words, index) => {
    const shared = quoteWords.filter((word) => words.has(word)).length;
    return shared / quoteWords.length >= QUOTE_MIN_WORD_OVERLAP && hasDigitsOf(index);
  });
}

function overlapsAny(normalizedTitle: string, seen: string[]): boolean {
  return seen.some(
    (other) =>
      other.length > 0 &&
      (normalizedTitle === other ||
        normalizedTitle.includes(other) ||
        other.includes(normalizedTitle)),
  );
}

/**
 * Keeps at most two confident moments whose quote is from a NEW line and whose
 * title was not already shown (or repeated within this answer). The speaker is
 * the matched line's label, not the model's.
 */
export function filterMoments(input: {
  candidates: unknown;
  newLines: LiveTranscriptLine[];
  alreadyShown: string[];
}): LiveMoment[] {
  const candidates = Array.isArray(input.candidates) ? input.candidates : [];
  const seen = input.alreadyShown.map(normalizeForMatch).filter(Boolean);
  const newLineTexts = input.newLines.map((line) => line.text);

  const confident = candidates
    .filter((candidate): candidate is LiveMomentCandidate => {
      if (!candidate || typeof candidate !== 'object') return false;
      const c = candidate as Partial<LiveMomentCandidate>;
      return (
        typeof c.kind === 'string' &&
        (LIVE_MOMENT_KINDS as readonly string[]).includes(c.kind) &&
        typeof c.title === 'string' &&
        typeof c.quote === 'string' &&
        typeof c.confidence === 'number' &&
        Number.isFinite(c.confidence) &&
        c.confidence >= LIVE_MOMENTS_MIN_CONFIDENCE &&
        c.confidence <= 1
      );
    })
    .sort((a, b) => b.confidence - a.confidence);

  const kept: LiveMoment[] = [];
  for (const candidate of confident) {
    if (kept.length >= LIVE_MOMENTS_MAX_MOMENTS) break;

    const title = cutTo(collapseWhitespace(candidate.title), LIVE_MOMENTS_TITLE_MAX_CHARS);
    const normalizedTitle = normalizeForMatch(title);
    if (!normalizedTitle) continue;
    const lineIndex = matchQuoteToNewLine(candidate.quote, newLineTexts, {
      containmentOnly: CONTAINMENT_ONLY_KINDS.has(candidate.kind),
    });
    if (lineIndex < 0) continue;
    if (overlapsAny(normalizedTitle, seen)) continue;

    seen.push(normalizedTitle);
    const speaker = collapseWhitespace(input.newLines[lineIndex].speaker);
    kept.push({
      kind: candidate.kind,
      title,
      speaker: speaker || null,
      quote: collapseWhitespace(candidate.quote),
    });
  }
  return kept;
}

export function cleanRecap(recap: unknown): string[] {
  if (!Array.isArray(recap)) return [];
  return recap
    .filter((line): line is string => typeof line === 'string')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, LIVE_MOMENTS_RECAP_MAX_LINES)
    .map((line) => cutTo(line, LIVE_MOMENTS_RECAP_LINE_MAX_CHARS));
}
