import { FLOW_ACTIVATION_WORDS, countableWords, flowSttKey, recordFlowWordsSchema } from './flow-activation';
import { isPerkCode } from './perks';
import { createSwitchRequestSchema } from './switch-requests';

describe('countableWords', () => {
  it('counts what was reported for a normal take', () => {
    expect(countableWords({ words: 40, durationMs: 20_000 })).toBe(40);
  });

  it('caps words by how long the person talked (300 a minute)', () => {
    expect(countableWords({ words: 5_000, durationMs: 60_000 })).toBe(300);
  });

  it('never counts more than 500 words for one take, so no single report reaches the goal', () => {
    expect(countableWords({ words: 20_000, durationMs: 60 * 60 * 1000 })).toBe(500);
    expect(countableWords({ words: 20_000, durationMs: 60 * 60 * 1000 })).toBeLessThan(FLOW_ACTIVATION_WORDS);
  });

  it('counts nothing for a take with no audio time', () => {
    expect(countableWords({ words: 100, durationMs: 0 })).toBe(0);
  });

  it('needs at least one real take of speech to reach the goal', () => {
    expect(FLOW_ACTIVATION_WORDS).toBe(2_000);
  });
});

describe('recordFlowWordsSchema', () => {
  it('rejects fractions, zero and negative numbers', () => {
    expect(recordFlowWordsSchema.safeParse({ words: 1.5, durationMs: 1000 }).success).toBe(false);
    expect(recordFlowWordsSchema.safeParse({ words: 0, durationMs: 1000 }).success).toBe(false);
    expect(recordFlowWordsSchema.safeParse({ words: 10, durationMs: -1 }).success).toBe(false);
  });
});

describe('flowSttKey', () => {
  it('does not put the raw user id in Redis', () => {
    expect(flowSttKey('user_123')).toMatch(/^flow:stt:[0-9a-f]{64}$/);
    expect(flowSttKey('user_123')).not.toContain('user_123');
  });
});

describe('perk codes', () => {
  it('knows ANTLER50 and DFHQ50, in any case, and nothing else', () => {
    expect(isPerkCode('ANTLER50')).toBe(true);
    expect(isPerkCode('dfhq50')).toBe(true);
    expect(isPerkCode('FREE100')).toBe(false);
  });
});

describe('createSwitchRequestSchema', () => {
  it('accepts a request from the /switch form', () => {
    const parsed = createSwitchRequestSchema.safeParse({
      name: 'Sam Lee',
      email: 'sam@example.com',
      app: 'Wispr Flow',
      plan: 'Pro, monthly',
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects apps we do not list', () => {
    expect(
      createSwitchRequestSchema.safeParse({ name: 'Sam', email: 'sam@example.com', app: 'Notion', plan: 'Plus' }).success,
    ).toBe(false);
  });
});
