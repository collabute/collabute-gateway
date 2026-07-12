import { createHash } from 'crypto';
import {
  generateBoundOAuthState,
  generateOAuthState,
  hashOAuthSecret,
  returnTargetFromValidatedOAuthState,
} from './oauth-state.util';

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

describe('return-target-bound OAuth state', () => {
  it('binds mobile to the full one-time state without accepting a URL', () => {
    const state = generateBoundOAuthState('mobile');

    expect(state).toMatch(/^[A-Za-z0-9_-]{43}\.mobile$/);
    expect(returnTargetFromValidatedOAuthState(state)).toBe('mobile');
  });

  it('keeps existing web states unchanged', () => {
    const state = generateBoundOAuthState();

    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(returnTargetFromValidatedOAuthState(state)).toBeUndefined();
  });

  it('binds an explicit web return target to the one-time state', () => {
    const state = generateBoundOAuthState('web');

    expect(state).toMatch(/^[A-Za-z0-9_-]{43}\.web$/);
    expect(returnTargetFromValidatedOAuthState(state)).toBe('web');
  });

  it('makes a tampered return marker fail the stored hash comparison', () => {
    const mobileState = generateBoundOAuthState('mobile');
    const tampered = mobileState.replace(/\.mobile$/, '');

    expect(hashOAuthSecret(tampered)).not.toBe(hashOAuthSecret(mobileState));
  });
});
