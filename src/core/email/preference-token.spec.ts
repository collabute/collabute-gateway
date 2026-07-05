import { signPreferenceToken, verifyPreferenceToken } from './preference-token';

const SECRET = 'a'.repeat(32);

describe('preference-token', () => {
  it('round-trips a userId through sign and verify', async () => {
    const token = await signPreferenceToken('user_123', SECRET);
    const payload = await verifyPreferenceToken(token, SECRET);
    expect(payload.userId).toBe('user_123');
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await signPreferenceToken('user_123', SECRET);
    await expect(verifyPreferenceToken(token, 'b'.repeat(32))).rejects.toThrow();
  });

  it('rejects a malformed token', async () => {
    await expect(verifyPreferenceToken('not-a-real-token', SECRET)).rejects.toThrow();
  });
});
