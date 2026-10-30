export interface DictationAllowance {
  allowed: boolean;
  limited: boolean;
  used: number;
  limit: number | null;
  reason?: 'PAST_DUE';
}

export function decideDictationAllowance(input: { paymentBlocked: boolean }): DictationAllowance {
  if (input.paymentBlocked) {
    return { allowed: false, limited: true, used: 0, limit: null, reason: 'PAST_DUE' };
  }
  return { allowed: true, limited: false, used: 0, limit: null };
}
