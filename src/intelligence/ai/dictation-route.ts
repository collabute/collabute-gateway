import { createId } from '@/database/schema/utils';
import type {
  AgentMemoryStoreRequest,
  AgentMemoryType,
} from '@/intelligence/context-graph/interfaces/agent-memory.interface';

export const DICTATION_DECISION_MODEL = 'typesafe-ai/jev' as const;
export const AI_GATEWAY_EVALUATE_URL = 'https://ai-gateway.vercel.sh/v1/evaluate';
export const DICTATION_EVALUATE_URL = AI_GATEWAY_EVALUATE_URL;

const MEMORY_PROBABILITY_MIN = 0.6;
const TRANSCRIPT_MAX = 4_000;

const MEMORY_TYPES: readonly AgentMemoryType[] = ['fact', 'preference', 'decision', 'context'];

export interface DictationRouteResult {
  action: 'paste' | 'memory';
}

interface ChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities?: Record<string, number>;
}

interface RouteFinishedTranscriptInput {
  transcript: string;
  userId: string;
  organizationId: string | null;
  evaluate: (transcript: string) => Promise<unknown>;
  store: (request: AgentMemoryStoreRequest) => Promise<number>;
  now?: () => string;
  createMemoryId?: () => string;
}

export function dictationEvaluationBody(transcript: string): {
  model: typeof DICTATION_DECISION_MODEL;
  state: { transcript: string };
  questions: {
    destination: {
      type: 'choice';
      instructions: string;
      criteria: { paste: string; memory: string };
    };
    kind: {
      type: 'choice';
      instructions: string;
      criteria: Record<AgentMemoryType, string>;
    };
  };
} {
  return {
    model: DICTATION_DECISION_MODEL,
    state: { transcript: transcript.slice(0, TRANSCRIPT_MAX) },
    questions: {
      destination: {
        type: 'choice',
        instructions:
          'The speaker just finished and stopped dictation. Using only `transcript`, decide what they want done with those words.',
        criteria: {
          paste:
            'They are dictating text to insert where the cursor is: a message, sentence, prompt, or anything meant to be typed into the current field.',
          memory:
            'The utterance itself asks to remember, note, or keep a fact about the speaker, their work, or their preferences for later. It is not text for the current field.',
        },
      },
      kind: {
        type: 'choice',
        instructions:
          'If `transcript` is something to remember, what kind of memory is it? Ignore this when the words are just text to type.',
        criteria: {
          preference: 'A personal preference or a way they like to work.',
          fact: 'A fact about the speaker, their team, or their work.',
          decision: 'A decision they made.',
          context: 'Background that is none of the other kinds.',
        },
      },
    },
  };
}

export function decideDictation(body: unknown): {
  action: 'paste' | 'memory';
  kind: AgentMemoryType;
  confidence: number;
} {
  const paste = { action: 'paste' as const, kind: 'context' as const, confidence: 0 };
  const answers = readAnswers(body);
  const destination = answers?.destination;
  if (!isChoice(destination) || destination.choice !== 'memory') return paste;

  const probability = destination.probabilities?.memory;
  if (typeof probability === 'number' && probability < MEMORY_PROBABILITY_MIN) return paste;

  const kindAnswer = answers?.kind;
  const kind =
    isChoice(kindAnswer) && isMemoryType(kindAnswer.choice) ? kindAnswer.choice : 'context';

  return {
    action: 'memory',
    kind,
    confidence: typeof probability === 'number' ? probability : 1,
  };
}

export async function routeFinishedTranscript(
  input: RouteFinishedTranscriptInput,
): Promise<DictationRouteResult> {
  const transcript = input.transcript.trim().slice(0, TRANSCRIPT_MAX);
  if (!transcript || !input.organizationId) return { action: 'paste' };

  let body: unknown;
  try {
    body = await input.evaluate(transcript);
  } catch {
    return { action: 'paste' };
  }

  const decision = decideDictation(body);
  if (decision.action !== 'memory') return { action: 'paste' };

  const now = (input.now ?? (() => new Date().toISOString()))();
  const memory = {
    id: input.createMemoryId?.() ?? `memory_${createId()}`,
    userId: input.userId,
    organizationId: input.organizationId,
    type: decision.kind,
    content: transcript,
    source: 'user_explicit' as const,
    confidence: decision.confidence,
    createdAt: now,
    lastReferencedAt: now,
  };

  try {
    const stored = await input.store({
      userId: input.userId,
      organizationId: input.organizationId,
      memories: [memory],
    });
    return stored > 0 ? { action: 'memory' } : { action: 'paste' };
  } catch {
    return { action: 'paste' };
  }
}

/**
 * `transcript` is required. When the desktop also sends `cleaned` (the
 * dictation-clean output), route on that so a saved memory holds the clean text.
 */
export function readDictationRouteText(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const transcript = trimmedString((body as { transcript?: unknown }).transcript);
  if (!transcript) return null;
  return trimmedString((body as { cleaned?: unknown }).cleaned) ?? transcript;
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function readAnswers(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object') return null;
  const answers = (body as { answers?: unknown }).answers;
  if (!answers || typeof answers !== 'object') return null;
  return answers as Record<string, unknown>;
}

function isChoice(value: unknown): value is ChoiceAnswer {
  if (!value || typeof value !== 'object') return false;
  const answer = value as { type?: unknown; choice?: unknown };
  return answer.type === 'choice' && typeof answer.choice === 'string';
}

function isMemoryType(value: string): value is AgentMemoryType {
  return MEMORY_TYPES.some((type) => type === value);
}
