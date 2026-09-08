import { createHash } from 'crypto';
import { normalizeGranolaNote } from './granola-note-mapper';
import type { GranolaNormalizedNote } from './granola.types';

/**
 * Granola's CSV export (Settings → Profile → Generate CSV) is not formally
 * documented, so columns are matched by normalized header name. Transcript
 * columns are intentionally ignored: v1 imports summaries + private notes only.
 */
const COLUMN_ALIASES = {
  id: ['id', 'noteid', 'documentid'],
  title: ['title', 'name', 'meetingtitle'],
  createdAt: ['createdat', 'created', 'date', 'meetingdate', 'starttime', 'scheduledstarttime'],
  summary: ['summary', 'summarymarkdown', 'summarytext', 'notes', 'notesmarkdown', 'enhancednotes'],
  privateNotes: [
    'privatenotes',
    'privatenotesmarkdown',
    'privatenotestext',
    'mynotes',
    'usernotes',
  ],
  attendees: ['attendees', 'participants', 'people'],
  folders: ['folder', 'folders', 'lists', 'folderpath'],
  webUrl: ['url', 'link', 'weburl', 'noteurl'],
} as const;

type ColumnKey = keyof typeof COLUMN_ALIASES;

export class GranolaCsvParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GranolaCsvParseError';
  }
}

export function parseGranolaCsv(csv: string): GranolaNormalizedNote[] {
  const rows = parseCsvRows(csv.replace(/^\uFEFF/, ''));
  const [headerRow, ...dataRows] = rows;
  if (!headerRow || headerRow.every((cell) => !cell.trim())) {
    throw new GranolaCsvParseError('The CSV file has no header row.');
  }

  const columns = resolveColumns(headerRow);
  if (columns.title === undefined || columns.summary === undefined) {
    throw new GranolaCsvParseError(
      `Could not find title and summary columns. Found: ${headerRow.join(', ')}`,
    );
  }

  const seen = new Set<string>();
  const notes: GranolaNormalizedNote[] = [];
  for (const row of dataRows) {
    if (row.every((cell) => !cell.trim())) continue;
    const read = (key: ColumnKey): string | null => {
      const index = columns[key];
      return index === undefined ? null : (row[index] ?? '').trim() || null;
    };

    const title = read('title');
    const summary = read('summary');
    const privateNotes = read('privateNotes');
    if (!summary && !privateNotes) continue;

    const createdAt = read('createdAt');
    const externalId = read('id') ?? deriveCsvId(title, createdAt, summary);
    if (seen.has(externalId)) continue;
    seen.add(externalId);

    notes.push(
      normalizeGranolaNote({
        externalId,
        title,
        summary,
        privateNotes,
        occurredAt: createdAt,
        attendees: splitList(read('attendees')),
        folders: splitList(read('folders')),
        webUrl: read('webUrl'),
      }),
    );
  }
  return notes;
}

function resolveColumns(header: string[]): Partial<Record<ColumnKey, number>> {
  const normalized = header.map((cell) => cell.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const columns: Partial<Record<ColumnKey, number>> = {};
  for (const key of Object.keys(COLUMN_ALIASES) as ColumnKey[]) {
    for (const alias of COLUMN_ALIASES[key]) {
      const index = normalized.indexOf(alias);
      if (index !== -1) {
        columns[key] = index;
        break;
      }
    }
  }
  return columns;
}

function deriveCsvId(...parts: Array<string | null>): string {
  const hash = createHash('sha256').update(parts.map((part) => part ?? '').join('\u0000'));
  return `csv_${hash.digest('hex').slice(0, 16)}`;
}

function splitList(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/[;,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Minimal RFC 4180 reader: quoted fields, escaped quotes, embedded newlines. */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (inQuotes) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
