import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Words a person must dictate with Flow before referral gifts and affiliate bounties unlock. */
export const FLOW_ACTIVATION_WORDS = 2_000;

/** Fast speech is about 200 words a minute; anything above 300 isn't a person talking. */
const MAX_WORDS_PER_MINUTE = 300;
/** One take never counts for more than this, however long it ran. */
const MAX_WORDS_PER_TAKE = 2_500;

/** How long after a voice token is issued its words can be reported. */
export const FLOW_STT_WINDOW_SECONDS = 30 * 60;

export const recordFlowWordsSchema = z.object({
  words: z.number().int().min(1).max(20_000),
  durationMs: z.number().int().min(0).max(60 * 60 * 1000),
});

export type RecordFlowWordsInput = z.infer<typeof recordFlowWordsSchema>;

/**
 * The words we count for one take: what the app reports, capped by how long the
 * person talked and a per-take ceiling. A script posting big numbers gets little.
 */
export function countableWords(input: RecordFlowWordsInput): number {
  const bySpeech = Math.ceil((input.durationMs / 60_000) * MAX_WORDS_PER_MINUTE);
  return Math.max(0, Math.min(input.words, bySpeech, MAX_WORDS_PER_TAKE));
}

/** Redis key set when a voice (transcription) token is issued. Words only count inside that window. */
export function flowSttKey(userId: string): string {
  return `flow:stt:${createHash('sha256').update(userId).digest('hex')}`;
}

export interface FlowProgress {
  wordsTotal: number;
  goal: number;
  activated: boolean;
}
