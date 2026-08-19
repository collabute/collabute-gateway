import { githubFullNamesFromAllowed, matchesAllowedGithubRepo } from './github.types';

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
