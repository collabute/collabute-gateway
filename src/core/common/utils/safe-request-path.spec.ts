import { safeRequestPath } from './safe-request-path';

describe('safeRequestPath', () => {
  it('removes query strings and fragments', () => {
    expect(safeRequestPath('/api/oauth/callback?code=secret&state=private#fragment')).toBe(
      '/api/oauth/callback',
    );
  });

  it('handles absolute URLs and strips control characters', () => {
    expect(safeRequestPath('https://api.collabute.ai/api/tasks?token=secret\nforged')).toBe(
      '/api/tasks',
    );
  });

  it('uses a safe fallback for missing values', () => {
    expect(safeRequestPath(undefined)).toBe('/');
  });
});
