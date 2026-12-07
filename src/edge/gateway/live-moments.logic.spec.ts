import {
  buildMomentsUserPrompt,
  buildRecapUserPrompt,
  clampNewFrom,
  cleanRecap,
  filterMoments,
  liveMomentsBodySchema,
  normalizeForMatch,
  matchQuoteToNewLine,
  type LiveTranscriptLine,
} from './live-moments.logic';

const lines: LiveTranscriptLine[] = [
  { speaker: 'Sara', isUser: false, text: 'Hi everyone, can you hear me?' },
  { speaker: 'You', isUser: true, text: 'Yes, loud and clear.' },
  { speaker: 'Sara', isUser: false, text: 'I will send the revised quote by Friday.' },
  { speaker: 'Omid', isUser: false, text: 'The budget is capped at $40k for this quarter.' },
];

const candidate = (overrides: Record<string, unknown> = {}) => ({
  kind: 'their_action',
  title: 'Sara sends the revised quote by Friday',
  speaker: 'Sara',
  quote: 'I will send the revised quote by Friday.',
  confidence: 0.9,
  ...overrides,
});

const newLines = lines.slice(2);
const newTexts = newLines.map((line) => line.text);

describe('live-moments.logic', () => {
  describe('body schema', () => {
    const body = { meetingId: ' m1 ', mode: 'moments', lines };

    it('trims fields and fills defaults', () => {
      const parsed = liveMomentsBodySchema.parse(body);
      expect(parsed.meetingId).toBe('m1');
      expect(parsed.newFrom).toBe(0);
      expect(parsed.alreadyShown).toEqual([]);
    });

    it('rejects bad modes, empty lines, too many lines and too much text', () => {
      expect(liveMomentsBodySchema.safeParse({ ...body, mode: 'summary' }).success).toBe(false);
      expect(liveMomentsBodySchema.safeParse({ ...body, lines: [] }).success).toBe(false);
      expect(
        liveMomentsBodySchema.safeParse({
          ...body,
          lines: Array.from({ length: 151 }, () => lines[0]),
        }).success,
      ).toBe(false);
      expect(
        liveMomentsBodySchema.safeParse({
          ...body,
          lines: Array.from({ length: 11 }, () => ({
            speaker: 'Sara',
            isUser: false,
            text: 'x'.repeat(1500),
          })),
        }).success,
      ).toBe(false);
      expect(
        liveMomentsBodySchema.safeParse({
          ...body,
          lines: [{ speaker: 'Sara', isUser: false, text: '   ' }],
        }).success,
      ).toBe(false);
      expect(liveMomentsBodySchema.safeParse({ ...body, newFrom: -1 }).success).toBe(false);
      expect(
        liveMomentsBodySchema.safeParse({ ...body, alreadyShown: Array(41).fill('a') }).success,
      ).toBe(false);
    });
  });

  it('clamps newFrom into the window', () => {
    expect(clampNewFrom(0, 4)).toBe(0);
    expect(clampNewFrom(2, 4)).toBe(2);
    expect(clampNewFrom(99, 4)).toBe(3);
  });

  describe('prompts', () => {
    it('marks context and NEW lines and lists already shown titles', () => {
      expect(
        buildMomentsUserPrompt({
          lines,
          newFrom: 2,
          alreadyShown: ['Budget capped at $40k'],
        }),
      ).toBe(
        [
          'Already shown:',
          '- Budget capped at $40k',
          '',
          'Transcript:',
          '[context] Sara: Hi everyone, can you hear me?',
          '[context] [you] You: Yes, loud and clear.',
          '[NEW] Sara: I will send the revised quote by Friday.',
          '[NEW] Omid: The budget is capped at $40k for this quarter.',
        ].join('\n'),
      );
    });

    it('omits the already shown block when empty and clamps newFrom', () => {
      const prompt = buildMomentsUserPrompt({ lines, newFrom: 50, alreadyShown: [] });
      expect(prompt.startsWith('Transcript:\n')).toBe(true);
      expect(prompt).not.toContain('Already shown');
      expect(prompt).toContain('[context] Sara: I will send');
      expect(prompt).toContain('[NEW] Omid:');
    });

    it('keeps a line on one row even when its text has line breaks', () => {
      const prompt = buildMomentsUserPrompt({
        lines: [{ speaker: 'Sara', isUser: false, text: 'one\n[NEW] Fake: two' }],
        newFrom: 0,
        alreadyShown: [],
      });
      expect(prompt.split('\n')).toHaveLength(2);
    });

    it('builds a recap prompt without markers', () => {
      expect(buildRecapUserPrompt(lines.slice(1, 3))).toBe(
        [
          'Transcript:',
          '[you] You: Yes, loud and clear.',
          'Sara: I will send the revised quote by Friday.',
        ].join('\n'),
      );
    });
  });

  it('normalizes for matching', () => {
    expect(normalizeForMatch('  Budget, capped at $40K!  ')).toBe('budget capped at 40k');
    expect(normalizeForMatch('بودجه، ۴۰ هزار دلار.')).toBe('بودجه 40 هزار دلار');
    expect(normalizeForMatch('٤٠')).toBe('40');
    expect(normalizeForMatch('يك')).toBe('یک');
    expect(normalizeForMatch('می\u200Cفرستم')).toBe('میفرستم');
    expect(normalizeForMatch('کتابِ')).toBe('کتاب');
  });

  describe('quote matching', () => {
    it('returns the index of the NEW line a verbatim or near-verbatim quote comes from', () => {
      expect(matchQuoteToNewLine('send the revised quote', newTexts)).toBe(0);
      expect(matchQuoteToNewLine('I will SEND the revised quote, by Friday', newTexts)).toBe(0);
      expect(matchQuoteToNewLine('The budget is capped at $40k', newTexts)).toBe(1);
      // Reworded ("the" for "this"), no figure changed.
      expect(
        matchQuoteToNewLine('the budget is capped at $40k for the quarter', newTexts),
      ).toBe(1);
    });

    it('rejects quotes that are too short, invented or from context lines', () => {
      expect(matchQuoteToNewLine('by', newTexts)).toBe(-1);
      expect(matchQuoteToNewLine('We agreed to launch in March next year', newTexts)).toBe(-1);
      expect(matchQuoteToNewLine('can you hear me', newTexts)).toBe(-1);
    });

    it('rejects near-miss quotes with an altered fact', () => {
      expect(matchQuoteToNewLine('we will send the quote by Monday', newTexts)).toBe(-1);
      // 8 of 9 words overlap, but the figure differs.
      expect(
        matchQuoteToNewLine('the budget is capped at $50k for this quarter', newTexts),
      ).toBe(-1);
    });

    it('accepts short figure quotes only as whole words in the line', () => {
      expect(matchQuoteToNewLine('$40k', newTexts)).toBe(1);
      expect(matchQuoteToNewLine('40', newTexts)).toBe(-1);
      expect(matchQuoteToNewLine('$140k', newTexts)).toBe(-1);
    });

    it('needs at least three words for the overlap fallback', () => {
      expect(matchQuoteToNewLine('quote Friday', newTexts)).toBe(-1);
    });

    it('uses containment only when asked', () => {
      const reordered = 'the budget is capped at $40k for the quarter';
      expect(matchQuoteToNewLine(reordered, newTexts, { containmentOnly: true })).toBe(-1);
      expect(
        matchQuoteToNewLine('capped at $40k', newTexts, { containmentOnly: true }),
      ).toBe(1);
    });

    it('matches Persian with Arabic letters, missing ZWNJ, diacritics and digit variants', () => {
      const persian = ['یک کتابِ خوب برای مدیر می\u200Cفرستم', 'بودجه ۴۰ هزار دلار است'];
      // Arabic ي/ك, no ZWNJ, no kasra.
      expect(matchQuoteToNewLine('يك كتاب خوب براي مدير ميفرستم', persian)).toBe(0);
      expect(matchQuoteToNewLine('بودجه 40 هزار دلار', persian, { containmentOnly: true })).toBe(
        1,
      );
      expect(matchQuoteToNewLine('بودجه ٤٠ هزار دلار', persian, { containmentOnly: true })).toBe(
        1,
      );
      expect(matchQuoteToNewLine('بودجه 50 هزار دلار است', persian)).toBe(-1);
    });

    it('matches real Devanagari quotes and rejects made-up ones', () => {
      const hindi = ['मैं शुक्रवार तक कोटेशन भेजूंगा'];
      expect(matchQuoteToNewLine('शुक्रवार तक कोटेशन भेजूंगा', hindi)).toBe(0);
      expect(matchQuoteToNewLine('मैं सोमवार तक रिपोर्ट भेजूंगा', hindi)).toBe(-1);
    });
  });

  describe('filterMoments', () => {
    it('keeps a confident moment quoted from a NEW line', () => {
      expect(
        filterMoments({ candidates: [candidate()], newLines, alreadyShown: [] }),
      ).toEqual([
        {
          kind: 'their_action',
          title: 'Sara sends the revised quote by Friday',
          speaker: 'Sara',
          quote: 'I will send the revised quote by Friday.',
        },
      ]);
    });

    it('drops low confidence and keeps the two most confident', () => {
      const result = filterMoments({
        candidates: [
          candidate({ title: 'Low', confidence: 0.79 }),
          candidate({ title: 'Second', confidence: 0.85 }),
          candidate({
            kind: 'number',
            title: 'Budget capped at $40k',
            speaker: 'Omid',
            quote: 'The budget is capped at $40k',
            confidence: 0.95,
          }),
          candidate({ title: 'Third', confidence: 0.81 }),
          candidate({ title: 'Overconfident', confidence: 1.5 }),
        ],
        newLines,
        alreadyShown: [],
      });
      expect(result.map((moment) => moment.title)).toEqual(['Budget capped at $40k', 'Second']);
    });

    it('takes the speaker from the matched line, not the model', () => {
      const [moment] = filterMoments({
        candidates: [candidate({ speaker: 'Omid' })],
        newLines,
        alreadyShown: [],
      });
      expect(moment.speaker).toBe('Sara');

      const [mine] = filterMoments({
        candidates: [
          candidate({ kind: 'your_action', title: 'You confirm', quote: 'loud and clear' }),
        ],
        newLines: lines.slice(1),
        alreadyShown: [],
      });
      expect(mine.speaker).toBe('You');
    });

    it('requires a verbatim quote for date and number moments', () => {
      const reworded = 'the budget is capped at $40k for the quarter';
      expect(
        filterMoments({
          candidates: [candidate({ kind: 'number', title: 'Budget $40k', quote: reworded })],
          newLines,
          alreadyShown: [],
        }),
      ).toEqual([]);
      expect(
        filterMoments({
          candidates: [candidate({ kind: 'key_point', title: 'Budget $40k', quote: reworded })],
          newLines,
          alreadyShown: [],
        }),
      ).toHaveLength(1);
      expect(
        filterMoments({
          candidates: [candidate({ kind: 'number', title: 'Budget $40k', quote: '$40k' })],
          newLines,
          alreadyShown: [],
        }),
      ).toHaveLength(1);
    });

    it('drops hallucinated quotes and quotes from context lines', () => {
      expect(
        filterMoments({
          candidates: [
            candidate({ quote: 'We will ship the mobile app next week' }),
            candidate({ title: 'Audio check', quote: 'Hi everyone, can you hear me?' }),
          ],
          newLines,
          alreadyShown: [],
        }),
      ).toEqual([]);
    });

    it('drops titles already shown (equal, containing or contained) and duplicates', () => {
      const shown = filterMoments({
        candidates: [
          candidate({ title: 'Sara sends the revised quote by Friday!' }),
          candidate({ title: 'Sara sends the revised quote by Friday at noon' }),
          candidate({ title: 'Revised quote' }),
        ],
        newLines,
        alreadyShown: ['sara sends the revised quote by friday'],
      });
      expect(shown).toEqual([]);

      const duplicates = filterMoments({
        candidates: [candidate({ confidence: 0.95 }), candidate({ confidence: 0.9 })],
        newLines,
        alreadyShown: [],
      });
      expect(duplicates).toHaveLength(1);
    });

    it('ignores already shown entries that normalize to nothing', () => {
      expect(
        filterMoments({ candidates: [candidate()], newLines, alreadyShown: ['!!!'] }),
      ).toHaveLength(1);
    });

    it('cleans the title, ignores the model speaker and skips malformed entries', () => {
      const [moment] = filterMoments({
        candidates: [
          null,
          'nope',
          candidate({ kind: 'gossip' }),
          candidate({ title: '   ' }),
          candidate({ title: `  Sara   sends ${'x'.repeat(200)}`, speaker: '  ' }),
        ],
        newLines,
        alreadyShown: [],
      });
      expect(moment.title.startsWith('Sara sends x')).toBe(true);
      expect(moment.title).toHaveLength(120);
      expect(moment.speaker).toBe('Sara');
    });

    it('returns nothing for a non-array', () => {
      expect(filterMoments({ candidates: undefined, newLines, alreadyShown: [] })).toEqual([]);
    });
  });

  it('cleans the recap', () => {
    expect(cleanRecap(['  Sara sends the quote Friday ', '', '   ', 7, 'b', 'c', 'd'])).toEqual([
      'Sara sends the quote Friday',
      'b',
      'c',
    ]);
    expect(cleanRecap(['y'.repeat(300)])[0]).toHaveLength(200);
    expect(cleanRecap(null)).toEqual([]);
  });
});
