import { loadEnv } from '@/core/config/env';
loadEnv();

export const BRIEFING_MODEL = process.env.AI_BRIEFING_MODEL ?? 'anthropic/claude-haiku-4.5';
export const PROACTIVE_DECK_MODEL = process.env.AI_PROACTIVE_DECK_MODEL ?? 'anthropic/claude-haiku-4.5';
export const RECOMMENDATION_MODEL = process.env.AI_RECOMMENDATION_MODEL ?? 'anthropic/claude-haiku-4.5';
export const FEEDBACK_EXTRACTION_MODEL = process.env.AI_FEEDBACK_EXTRACTION_MODEL ?? 'anthropic/claude-haiku-4.5';
export const QUERY_EXPANSION_MODEL = process.env.AI_QUERY_EXPANSION_MODEL ?? 'gpt-4o-mini';
export const EMBEDDING_MODEL = process.env.AI_EMBEDDING_MODEL ?? 'text-embedding-3-large';
