export const LIVE_COACH_NOUL_THRESHOLD = 0.7;

const QUESTION_PREFIX =
  /^(who|what|when|where|why|how|can|could|would|will|did|do|are|is|have)\b/i;

export function isQuestionText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return trimmed.includes('?') || QUESTION_PREFIX.test(trimmed);
}

export function shouldOfferCoachFromNoul(
  noulValue: number,
  threshold = LIVE_COACH_NOUL_THRESHOLD,
): boolean {
  return noulValue >= threshold;
}
