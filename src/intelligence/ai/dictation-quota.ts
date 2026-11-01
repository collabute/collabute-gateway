export interface DictationAllowance {
  allowed: boolean;
  limited: boolean;
  used: number;
  limit: number | null;
  /** Kept for older desktop builds that still read it; never set now. */
  reason?: 'PAST_DUE';
}

/** Flow dictation is unlimited on every plan, Free included, and is never blocked by billing. */
export function decideDictationAllowance(): DictationAllowance {
  return { allowed: true, limited: false, used: 0, limit: null };
}
