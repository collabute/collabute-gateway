import {
  granolaSourceRef,
  granolaTags,
  hasImportableBody,
  mapGranolaApiNote,
  normalizeGranolaNote,
} from './granola-note-mapper';
import type { GranolaApiNote } from './granola.types';

const apiNote: GranolaApiNote = {
  id: 'not_1d3tmYTlCICgjy',
  title: '  Quarterly yoghurt budget review ',
  owner: { name: 'Oat Benson', email: 'oat@granola.ai' },
  created_at: '2026-01-27T15:30:00Z',
  updated_at: '2026-01-27T16:00:00Z',
  web_url: 'https://notes.granola.ai/d/abc',
  calendar_event: { scheduled_start_time: '2026-01-27T15:00:00Z' },
  attendees: [{ name: 'Oat Benson', email: 'oat@granola.ai' }, { email: 'pat@granola.ai' }],
  folder_membership: [{ id: 'fol_1', name: 'Finance' }],
  summary_text: 'plain summary',
  summary_markdown: '- Greek yoghurt wins',
  private_notes_markdown: 'remember the budget',
  private_notes_text: null,
};

describe('mapGranolaApiNote', () => {
  it('prefers markdown, uses calendar start as the date, and builds the document', () => {
    const note = mapGranolaApiNote(apiNote);

    expect(note.externalId).toBe('not_1d3tmYTlCICgjy');
    expect(note.title).toBe('Quarterly yoghurt budget review');
    expect(note.metadata).toEqual({
      occurredAt: '2026-01-27T15:00:00.000Z',
      attendees: ['Oat Benson', 'pat@granola.ai'],
      folders: ['Finance'],
      webUrl: 'https://notes.granola.ai/d/abc',
    });
    expect(note.content).toBe(
      [
        '# Quarterly yoghurt budget review',
        'Date: 2026-01-27',
        'Attendees: Oat Benson, pat@granola.ai',
        'Folders: Finance',
        'Source: Granola (https://notes.granola.ai/d/abc)',
        '',
        '## Summary',
        '',
        '- Greek yoghurt wins',
        '',
        '## Private notes',
        '',
        'remember the budget',
      ].join('\n'),
    );
  });

  it('falls back to plain text and created_at when markdown and calendar are missing', () => {
    const note = mapGranolaApiNote({
      ...apiNote,
      calendar_event: null,
      summary_markdown: null,
      private_notes_markdown: null,
    });

    expect(note.metadata.occurredAt).toBe('2026-01-27T15:30:00.000Z');
    expect(note.content).toContain('## Summary\n\nplain summary');
    expect(note.content).not.toContain('## Private notes');
  });

  it('never emits a transcript section', () => {
    const note = mapGranolaApiNote({
      ...apiNote,
      transcript: [{ speaker: { source: 'microphone' }, text: 'secret' }],
    } as GranolaApiNote);
    expect(note.content).not.toContain('secret');
  });
});

describe('normalizeGranolaNote', () => {
  it('defaults the title and drops empty metadata lines', () => {
    const note = normalizeGranolaNote({
      externalId: 'csv_1',
      title: null,
      summary: 'body',
      privateNotes: null,
      occurredAt: 'not a date',
      attendees: [' ', 'a', 'a'],
      folders: [],
      webUrl: null,
    });

    expect(note.title).toBe('Untitled Granola note');
    expect(note.metadata.occurredAt).toBeNull();
    expect(note.metadata.attendees).toEqual(['a']);
    expect(note.content.split('\n').slice(0, 3)).toEqual([
      '# Untitled Granola note',
      'Attendees: a',
      'Source: Granola',
    ]);
  });
});

describe('helpers', () => {
  it('flags notes without a body so they are skipped rather than embedded', () => {
    const empty = normalizeGranolaNote({
      externalId: 'x',
      title: 't',
      summary: '  ',
      privateNotes: null,
      occurredAt: null,
      attendees: [],
      folders: [],
      webUrl: null,
    });
    expect(hasImportableBody(empty)).toBe(false);
    expect(hasImportableBody(mapGranolaApiNote(apiNote))).toBe(true);
  });

  it('derives a stable source ref and folder tags', () => {
    const note = mapGranolaApiNote(apiNote);
    expect(granolaSourceRef(note.externalId)).toBe('granola:not_1d3tmYTlCICgjy');
    expect(granolaTags(note)).toEqual(['granola', 'Finance']);
  });
});
