import { createHash } from 'crypto';
import { generateOAuthState, hashOAuthSecret } from './oauth-state.util';

describe('hashOAuthSecret', () => {
  it('returns a hex sha256 digest of the input', () => {
    expect(hashOAuthSecret('some-state')).toBe(
      createHash('sha256').update('some-state').digest('hex'),
    );
  });

  it('is deterministic for the same input', () => {
    expect(hashOAuthSecret('abc')).toBe(hashOAuthSecret('abc'));
  });

  it('differs for different inputs', () => {
    expect(hashOAuthSecret('abc')).not.toBe(hashOAuthSecret('xyz'));
  });
});

describe('generateOAuthState', () => {
  it('generates a base64url string decoding to 32 bytes', () => {
    const state = generateOAuthState();
    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(state, 'base64url').length).toBe(32);
  });

  it('generates a different value on each call', () => {
    expect(generateOAuthState()).not.toBe(generateOAuthState());
  });
});
