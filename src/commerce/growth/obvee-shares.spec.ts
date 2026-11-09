import {
  OBVEE_SHARE_MAX_BODY,
  OBVEE_SHARE_TOKEN_PATTERN,
  answerSourceId,
  clipBody,
  createObveeShareSchema,
  newShareToken,
  sameAnswer,
  shareTitle,
} from './obvee-shares';

describe('Obvee share helpers', () => {
  it('makes 21-character URL-safe tokens', () => {
    for (let i = 0; i < 20; i += 1) expect(newShareToken()).toMatch(OBVEE_SHARE_TOKEN_PATTERN);
  });

  it('titles a share with the first line of the ask, cut at 90 characters', () => {
    expect(shareTitle('\nWhat did we decide on pricing?\nmore', 'x')).toBe('What did we decide on pricing?');
    expect(shareTitle('', 'An answer from Obvee')).toBe('An answer from Obvee');
    expect(shareTitle('a'.repeat(200), 'x')).toHaveLength(88);
  });

  it('caps very long bodies', () => {
    expect(clipBody('b'.repeat(OBVEE_SHARE_MAX_BODY + 50)).length).toBeLessThan(OBVEE_SHARE_MAX_BODY + 5);
  });

  it('shares answers by chat and text, tasks by id, and nothing else', () => {
    expect(createObveeShareSchema.safeParse({ kind: 'answer', conversationId: 'conv_1', text: 'Hi' }).success).toBe(true);
    expect(createObveeShareSchema.safeParse({ kind: 'answer', sourceId: 'm1' }).success).toBe(false);
    expect(createObveeShareSchema.safeParse({ kind: 'task', sourceId: 'job_1' }).success).toBe(true);
    expect(createObveeShareSchema.safeParse({ kind: 'meeting', sourceId: 'm1' }).success).toBe(false);
  });

  it('matches the shown answer to the saved one, ignoring whitespace', () => {
    const saved = 'You decided to ship pricing on Thursday.\n\n- Lite stays at $9\n- Pro at $29';
    expect(sameAnswer(saved, 'You decided to ship pricing on Thursday. - Lite stays at $9 - Pro at $29')).toBe(true);
    expect(sameAnswer(saved, 'Something Obvee never said, pretending to be an answer.')).toBe(false);
    expect(sameAnswer(saved, 'You')).toBe(false);
  });

  it('gives the same answer the same source id after a re-sync', () => {
    expect(answerSourceId('conv_1', 'a  b')).toBe(answerSourceId('conv_1', 'a b'));
    expect(answerSourceId('conv_1', 'a b')).not.toBe(answerSourceId('conv_2', 'a b'));
  });
});
