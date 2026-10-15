import { fileURLToPath, pathToFileURL } from 'node:url';
import { isEntrypoint } from './is-entrypoint';

describe('isEntrypoint', () => {
  const originalArgv = process.argv;
  const thisFile = fileURLToPath(import.meta.url);

  afterEach(() => {
    process.argv = originalArgv;
  });

  it('trusts import.meta.main when the runtime sets it', () => {
    expect(isEntrypoint({ main: true })).toBe(true);
  });

  it('matches the entry path when import.meta.main is missing (tsx, CommonJS)', () => {
    process.argv = ['node', thisFile];
    expect(isEntrypoint({ url: pathToFileURL(thisFile).href })).toBe(true);
  });

  it('is false for an imported module', () => {
    process.argv = ['node', '/somewhere/else.ts'];
    expect(isEntrypoint({ main: false, url: pathToFileURL(thisFile).href })).toBe(false);
    expect(isEntrypoint({})).toBe(false);
  });
});
