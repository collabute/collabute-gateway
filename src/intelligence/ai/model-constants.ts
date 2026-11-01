import {
  OPENROUTER_CHAT_MODEL,
  OPENROUTER_EMBEDDING_MODEL,
} from './openrouter-provider';

export const BRIEFING_MODEL = OPENROUTER_CHAT_MODEL;
export const PROACTIVE_DECK_MODEL = OPENROUTER_CHAT_MODEL;
export const RECOMMENDATION_MODEL = OPENROUTER_CHAT_MODEL;
export const FEEDBACK_EXTRACTION_MODEL = OPENROUTER_CHAT_MODEL;
export const QUERY_EXPANSION_MODEL = OPENROUTER_CHAT_MODEL;
export const EMBEDDING_MODEL = OPENROUTER_EMBEDDING_MODEL;
export const SCHEDULE_ICON_MODEL = 'xai/grok-imagine-image-2.0' as const;

/**
 * Flow dictation clean-up, called through Vercel AI Gateway (not OpenRouter).
 * Llama 4 Scout on Bedrock: Zero Data Retention, no reasoning step, ~225 ms
 * p50 time to first token. Every request also sets `zeroDataRetention: true`,
 * so an env override (`DICTATION_CLEAN_MODEL`) can never route to a provider
 * that keeps data; a model with no ZDR provider just fails and the transcript
 * is returned unchanged.
 */
export const DICTATION_CLEAN_MODEL = 'meta/llama-4-scout' as const;
