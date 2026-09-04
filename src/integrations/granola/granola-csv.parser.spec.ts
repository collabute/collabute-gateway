import { GranolaCsvParseError, parseCsvRows, parseGranolaCsv } from './granola-csv.parser';

const FIXTURE = [
  'ID,Title,Created At,Summary,Private Notes,Attendees,Folders,Transcript,URL',
  'not_a,Kickoff,2026-02-01T10:00:00Z,"- Agreed scope\n- Owner: Pat","my note",Pat; Sam,Product,"me: hello\nthem: hi",https://notes.granola.ai/d/a',
  'not_b,"Budget, Q2",2026-02-02T10:00:00Z,"He said ""go""",,,,long transcript,',
  'not_c,No summary,2026-02-03T10:00:00Z,,,,,transcript only,',
  'not_a,Duplicate,2026-02-04T10:00:00Z,dup,,,,,',
  ',,,,,,,,',
].join('\r\n');

describe('parseCsvRows', () => {
  it('handles quoted commas, escaped quotes, embedded newlines, and CRLF', () => {
    const rows = parseCsvRows('a,"b,c","d ""e""","f\ng"\r\nh,i,j,k\n');
    expect(rows).toEqual([
      ['a', 'b,c', 'd "e"', 'f\ng'],
      ['h', 'i', 'j', 'k'],
    ]);
  });
});

describe('parseGranolaCsv', () => {
  it('maps header aliases, ignores transcripts, skips summary-less rows and duplicates', () => {
    const notes = parseGranolaCsv(`\uFEFF${FIXTURE}`);

    expect(notes.map((note) => note.externalId)).toEqual(['not_a', 'not_b']);
    expect(notes[0].title).toBe('Kickoff');
    expect(notes[0].metadata).toEqual({
      occurredAt: '2026-02-01T10:00:00.000Z',
      attendees: ['Pat', 'Sam'],
      folders: ['Product'],
      webUrl: 'https://notes.granola.ai/d/a',
    });
    expect(notes[0].content).toContain('## Summary\n\n- Agreed scope\n- Owner: Pat');
    expect(notes[0].content).toContain('## Private notes\n\nmy note');
    expect(notes[0].content).not.toContain('them: hi');

    expect(notes[1].title).toBe('Budget, Q2');
    expect(notes[1].content).toContain('He said "go"');
  });

  it('derives a stable id when the export has no id column', () => {
    const csv = 'Title,Date,Notes\nStandup,2026-03-01,We shipped\n';
    const [first] = parseGranolaCsv(csv);
    const [again] = parseGranolaCsv(csv);
    expect(first.externalId).toMatch(/^csv_[0-9a-f]{16}$/);
    expect(first.externalId).toBe(again.externalId);
  });

  it('rejects files without recognizable title and summary columns', () => {
    expect(() => parseGranolaCsv('foo,bar\n1,2')).toThrow(GranolaCsvParseError);
    expect(() => parseGranolaCsv('')).toThrow(GranolaCsvParseError);
  });
});
