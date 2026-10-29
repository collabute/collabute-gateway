import {
  MEMORY_NAME_PATTERN,
  buildKeywordQuery,
  deriveMemoryDescription,
  deriveMemoryName,
  deriveMemoryTitle,
  memoryFingerprint,
  normalizeMemoryText,
} from './user-memory.text';

describe('user memory text helpers', () => {
  it('treats case, punctuation and spacing differences as the same memory', () => {
    expect(normalizeMemoryText('  The user prefers DARK mode!! ')).toBe(
      'the user prefers dark mode',
    );
    expect(memoryFingerprint('The user prefers dark mode.')).toBe(
      memoryFingerprint('the user   prefers dark-mode'),
    );
    expect(memoryFingerprint('The user prefers dark mode.')).not.toBe(
      memoryFingerprint('The user prefers light mode.'),
    );
  });

  it('derives a kebab-case name from content', () => {
    const name = deriveMemoryName('Prefers morning meetings — never after 4pm, please!');
    expect(name).toBe('prefers-morning-meetings-never-after-4pm-please');
    expect(name).toMatch(MEMORY_NAME_PATTERN);
    expect(deriveMemoryName('Café résumé')).toBe('cafe-resume');
  });

  it('caps derived names and falls back for text without ASCII words', () => {
    const long = deriveMemoryName('word '.repeat(40));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toMatch(MEMORY_NAME_PATTERN);

    const japanese = deriveMemoryName('朝の会議が好き');
    expect(japanese).toMatch(/^memory-[0-9a-f]{8}$/);
    expect(deriveMemoryName('朝の会議が好き')).toBe(japanese);
  });

  it('derives a title from the first sentence and a one-line description', () => {
    expect(deriveMemoryTitle('# Works at Acme. Leads the platform team.')).toBe('Works at Acme');
    expect(deriveMemoryTitle('x'.repeat(200)).length).toBeLessThanOrEqual(80);
    expect(deriveMemoryDescription('Line one\n\nline   two')).toBe('Line one line two');
    expect(deriveMemoryDescription('word '.repeat(100)).length).toBeLessThanOrEqual(160);
  });

  it('builds an OR-ed websearch query from free text', () => {
    expect(buildKeywordQuery('What about the launch, or the budget?')).toBe('launch or budget');
    expect(buildKeywordQuery('?! a')).toBeNull();
    expect(buildKeywordQuery('what is it and when')).toBeNull();
    expect(buildKeywordQuery(undefined)).toBeNull();
  });

  it('drops stopwords before keeping the first 24 words', () => {
    const words = Array.from({ length: 30 }, (_, i) => `topic${i}`);
    const message = words.map((word) => `the ${word} and`).join(' ');

    const terms = buildKeywordQuery(message)?.split(' or ');

    expect(terms).toEqual(words.slice(0, 24));
  });
});
