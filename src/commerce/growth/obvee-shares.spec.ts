import { OBVEE_SHARE_MAX_BODY, OBVEE_SHARE_TOKEN_PATTERN, clipBody, createObveeShareSchema, newShareToken, shareTitle } from './obvee-shares';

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

  it('shares only answers and tasks', () => {
    expect(createObveeShareSchema.safeParse({ kind: 'answer', sourceId: 'm1' }).success).toBe(true);
    expect(createObveeShareSchema.safeParse({ kind: 'meeting', sourceId: 'm1' }).success).toBe(false);
  });
});
