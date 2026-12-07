import {
  OPENROUTER_CHAT_MODEL,
  OPENROUTER_EMBEDDING_MODEL,
} from './openrouter-provider';

export const BRIEFING_MODEL = OPENROUTER_CHAT_MODEL;
export const PROACTIVE_DECK_MODEL = OPENROUTER_CHAT_MODEL;
export const RECOMMENDATION_MODEL = OPENROUTER_CHAT_MODEL;
export const FEEDBACK_EXTRACTION_MODEL = OPENROUTER_CHAT_MODEL;
export const QUERY_EXPANSION_MODEL = OPENROUTER_CHAT_MODEL;
export const LIVE_MOMENTS_MODEL = OPENROUTER_CHAT_MODEL;
export const EMBEDDING_MODEL = OPENROUTER_EMBEDDING_MODEL;
export const SCHEDULE_ICON_MODEL = 'xai/grok-imagine-image-2.0' as const;

/**
 * Flow dictation clean-up, called through OpenRouter. Claude Haiku 5.5 with
 * reasoning off: fast, and good at Persian/Arabic, so it puts English words
 * spelled in Persian letters back into English (Llama 4 Scout didn't). Not
 * GLM 5.3 Flash or Gemini Flash: their reasoning is mandatory, too slow for
 * a paste the user is waiting on. Every request sets `provider.zdr` and
 * `data_collection: deny`, so an env override (`DICTATION_CLEAN_MODEL`) can
 * never route to a provider that keeps data; a model with no ZDR provider just
 * fails and the transcript is returned unchanged.
 */
export const DICTATION_CLEAN_MODEL = OPENROUTER_CHAT_MODEL;
