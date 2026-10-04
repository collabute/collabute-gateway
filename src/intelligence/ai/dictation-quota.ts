export const FREE_DICTATION_WORD_LIMIT = 2_000;
const TRANSCRIPT_MAX = 20_000;

export type DictationPlanTier = 'free' | 'small_teams' | 'big_teams';

export interface DictationAllowance {
  allowed: boolean;
  limited: boolean;
  used: number;
  limit: number | null;
  reason?: 'DICTATION_QUOTA_EXCEEDED' | 'PAST_DUE';
}

export function countDictationWords(raw: string): number {
  const text = raw.trim().slice(0, TRANSCRIPT_MAX);
  if (!text) return 0;
  return text.split(/\s+/).length;
}

export function dictationPeriod(now: Date): { periodStart: Date; periodEnd: Date } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    periodStart: new Date(Date.UTC(year, month, 1, 0, 0, 0, 0)),
    periodEnd: new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0)),
  };
}

export function decideDictationAllowance(input: {
  tier: string;
  paymentBlocked: boolean;
  wordsUsed: number;
}): DictationAllowance {
  if (input.paymentBlocked) {
    return {
      allowed: false,
      limited: true,
      used: input.wordsUsed,
      limit: FREE_DICTATION_WORD_LIMIT,
      reason: 'PAST_DUE',
    };
  }

  if (input.tier !== 'free') {
    return { allowed: true, limited: false, used: 0, limit: null };
  }

  const allowed = input.wordsUsed < FREE_DICTATION_WORD_LIMIT;
  return {
    allowed,
    limited: true,
    used: input.wordsUsed,
    limit: FREE_DICTATION_WORD_LIMIT,
    reason: allowed ? undefined : 'DICTATION_QUOTA_EXCEEDED',
  };
}
