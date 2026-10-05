import { createRequire } from 'node:module';

interface Braces {
  (input: string, options?: { expand?: boolean }): string[];
}

const braces = createRequire(__filename)('braces') as Braces;

describe('braces depth limit', () => {
  it('expands an ordinary pattern', () => {
    expect(braces('a/{b,c}/d', { expand: true })).toEqual(['a/b/d', 'a/c/d']);
  });

  it('rejects nesting past the max depth instead of overflowing the stack', () => {
    const pattern = `${'{'.repeat(101)}a,b${'}'.repeat(101)}`;

    expect(() => braces(pattern)).toThrow(/exceeds max depth/);
  });
});
