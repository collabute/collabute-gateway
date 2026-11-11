import { createHash } from 'node:crypto';
import { z } from 'zod';
import { flowTakeDetailsSchema } from './flow-insights';

/** Words a person must dictate with Flow before referral gifts and affiliate bounties unlock. */
export const FLOW_ACTIVATION_WORDS = 2_000;

/** Fast speech is about 200 words a minute; anything above 300 isn't a person talking. */
const MAX_WORDS_PER_MINUTE = 300;
/**
 * One take never counts for more than this, however long it ran. Well under the
 * goal, so reaching 2,000 words takes at least four real takes.
 */
const MAX_WORDS_PER_TAKE = 500;

/**
 * Each transcription token the gateway issues is one credit, and each reported
 * take spends one. The desktop mints a token per take (plus one spare), so real
 * dictation always has a credit and a replayed or invented report doesn't.
 */
export const FLOW_STT_WINDOW_SECONDS = 30 * 60;
export const FLOW_STT_MAX_CREDITS = 20;

export const recordFlowWordsSchema = z
  .object({
    words: z.number().int().min(1).max(20_000),
    durationMs: z.number().int().min(0).max(60 * 60 * 1000),
  })
  .extend(flowTakeDetailsSchema.shape);

export type RecordFlowWordsInput = z.infer<typeof recordFlowWordsSchema>;

/**
 * The words we count for one take: what the app reports, capped by how long the
 * person talked and a per-take ceiling. A script posting big numbers gets little.
 */
export function countableWords(input: Pick<RecordFlowWordsInput, 'words' | 'durationMs'>): number {
  const bySpeech = Math.ceil((input.durationMs / 60_000) * MAX_WORDS_PER_MINUTE);
  return Math.max(0, Math.min(input.words, bySpeech, MAX_WORDS_PER_TAKE));
}

/** Redis counter of unspent transcription-token credits for a user. */
export function flowSttKey(userId: string): string {
  return `flow:stt:${createHash('sha256').update(userId).digest('hex')}`;
}

/** Redis rate-limit window for a user's take reports. */
export function flowReportKey(userId: string): string {
  return `flow:report:${createHash('sha256').update(userId).digest('hex')}`;
}

/** Report calls per user per minute. Credits already cap what counts; this caps the load. */
export const FLOW_REPORT_RATE_LIMIT = 60;

export interface FlowProgress {
  wordsTotal: number;
  goal: number;
  activated: boolean;
}
