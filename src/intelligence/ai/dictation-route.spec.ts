import type { AgentMemoryStoreRequest } from '@/intelligence/context-graph/interfaces/agent-memory.interface';
import { decideDictation, readDictationRouteText, routeFinishedTranscript } from './dictation-route';

const memoryAnswer = {
  model: 'typesafe-ai/jev',
  answers: {
    destination: {
      type: 'choice',
      choice: 'memory',
      probabilities: { paste: 0.08, memory: 0.92 },
    },
    kind: {
      type: 'choice',
      choice: 'preference',
      probabilities: { preference: 0.9, fact: 0.1, decision: 0, context: 0 },
    },
  },
};

describe('decideDictation', () => {
  it('keeps ordinary dictation as text to paste', () => {
    expect(
      decideDictation({
        answers: {
          destination: {
            type: 'choice',
            choice: 'paste',
            probabilities: { paste: 0.97, memory: 0.03 },
          },
        },
      }).action,
    ).toBe('paste');
  });

  it('saves a clear remember utterance and keeps its kind', () => {
    expect(decideDictation(memoryAnswer)).toEqual({
      action: 'memory',
      kind: 'preference',
      confidence: 0.92,
    });
  });

  it('pastes when memory is only a weak possibility', () => {
    expect(
      decideDictation({
        answers: {
          destination: {
            type: 'choice',
            choice: 'memory',
            probabilities: { paste: 0.45, memory: 0.55 },
          },
        },
      }).action,
    ).toBe('paste');
  });

  it('pastes when the decision is missing', () => {
    expect(decideDictation(null).action).toBe('paste');
  });
});

describe('routeFinishedTranscript', () => {
  const stored: AgentMemoryStoreRequest[] = [];

  beforeEach(() => {
    stored.length = 0;
  });

  it('stores the finished transcript when Jev chooses memory', async () => {
    const result = await routeFinishedTranscript({
      transcript: ' Remember that I prefer morning meetings. ',
      userId: 'user_1',
      organizationId: 'org_1',
      evaluate: async () => memoryAnswer,
      store: async (request) => {
        stored.push(request);
        return 1;
      },
      now: () => '2026-10-04T12:00:00.000Z',
      createMemoryId: () => 'memory_test',
    });

    expect(result).toEqual({ action: 'memory' });
    expect(stored[0]?.memories[0]).toMatchObject({
      id: 'memory_test',
      userId: 'user_1',
      organizationId: 'org_1',
      type: 'preference',
      content: 'Remember that I prefer morning meetings.',
      source: 'user_explicit',
      confidence: 0.92,
    });
  });

  it('pastes when the memory cannot be stored', async () => {
    const result = await routeFinishedTranscript({
      transcript: 'Remember that I prefer morning meetings.',
      userId: 'user_1',
      organizationId: 'org_1',
      evaluate: async () => memoryAnswer,
      store: async () => 0,
    });

    expect(result).toEqual({ action: 'paste' });
  });

  it('pastes when Jev cannot be reached', async () => {
    const result = await routeFinishedTranscript({
      transcript: 'Ship the notes to the team.',
      userId: 'user_1',
      organizationId: 'org_1',
      evaluate: async () => {
        throw new Error('offline');
      },
      store: async () => 1,
    });

    expect(result).toEqual({ action: 'paste' });
  });
});

describe('readDictationRouteText', () => {
  it('routes on the raw transcript when no cleaned text is sent', () => {
    expect(readDictationRouteText({ transcript: '  um remember I like tea ' })).toBe(
      'um remember I like tea',
    );
  });

  it('routes on the cleaned text when the desktop sends it', () => {
    expect(
      readDictationRouteText({
        transcript: 'um remember I like uh tea',
        cleaned: ' Remember I like tea. ',
      }),
    ).toBe('Remember I like tea.');
  });

  it('falls back to the transcript when cleaned is blank or not a string', () => {
    expect(readDictationRouteText({ transcript: 'hello', cleaned: '  ' })).toBe('hello');
    expect(readDictationRouteText({ transcript: 'hello', cleaned: 42 })).toBe('hello');
  });

  it('still requires the transcript', () => {
    expect(readDictationRouteText({ cleaned: 'Remember I like tea.' })).toBeNull();
    expect(readDictationRouteText(null)).toBeNull();
  });
});
