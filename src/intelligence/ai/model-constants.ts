import { loadEnv } from '@/core/config/env';
loadEnv();

const DEFAULT_MODEL = process.env.DEFAULT_MODEL ?? 'anthropic/claude-haiku-4.5';

export const BRIEFING_MODEL = DEFAULT_MODEL;
export const PROACTIVE_DECK_MODEL = DEFAULT_MODEL;
export const RECOMMENDATION_MODEL = DEFAULT_MODEL;
export const FEEDBACK_EXTRACTION_MODEL = DEFAULT_MODEL;
export const QUERY_EXPANSION_MODEL = DEFAULT_MODEL;
export const EMBEDDING_MODEL = process.env.AI_EMBEDDING_MODEL ?? 'text-embedding-3-large';
