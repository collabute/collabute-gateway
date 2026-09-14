import {
  githubFullNamesFromAllowed,
  isGithubRepoFullName,
  matchesAllowedGithubRepo,
  parseGithubReturnTarget,
} from './github.types';

describe('parseGithubReturnTarget', () => {
  it('accepts desktop, web, and mobile', () => {
    expect(parseGithubReturnTarget('desktop')).toBe('desktop');
    expect(parseGithubReturnTarget('web')).toBe('web');
    expect(parseGithubReturnTarget('mobile')).toBe('mobile');
  });

  it('rejects unknown targets', () => {
    expect(parseGithubReturnTarget('app')).toBeUndefined();
    expect(parseGithubReturnTarget(undefined)).toBeUndefined();
  });
});

describe('isGithubRepoFullName', () => {
  it('accepts owner/name', () => {
    expect(isGithubRepoFullName('acme/web')).toBe(true);
  });

  it('rejects bare names', () => {
    expect(isGithubRepoFullName('web')).toBe(false);
    expect(isGithubRepoFullName('acme / web')).toBe(false);
  });
});

describe('allowedRepoIds matching', () => {
  it('accepts owner/name values stored by existing rows', () => {
    expect(
      matchesAllowedGithubRepo({ id: '42', fullName: 'acme/web' }, ['acme/web']),
    ).toBe(true);
  });

  it('accepts numeric GitHub repo IDs', () => {
    expect(
      matchesAllowedGithubRepo({ id: 42, fullName: 'acme/web' }, ['42']),
    ).toBe(true);
  });

  it('does not treat numeric IDs as full names', () => {
    expect(githubFullNamesFromAllowed(['42', 'acme/web', '  '])).toEqual(['acme/web']);
  });
});
