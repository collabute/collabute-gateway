import type { GranolaImportItemMetadata } from '@/database/schema';
import type { GranolaApiNote, GranolaNormalizedNote } from './granola.types';

export const GRANOLA_SOURCE_REF_PREFIX = 'granola:';

export interface GranolaNoteFields {
  externalId: string;
  title: string | null;
  summary: string | null;
  privateNotes: string | null;
  occurredAt: string | null;
  attendees: string[];
  folders: string[];
  webUrl: string | null;
}

/** Shape a Granola API note into the normalized import row. */
export function mapGranolaApiNote(note: GranolaApiNote): GranolaNormalizedNote {
  return normalizeGranolaNote({
    externalId: note.id,
    title: note.title,
    summary: pickText(note.summary_markdown, note.summary_text),
    privateNotes: pickText(note.private_notes_markdown, note.private_notes_text),
    occurredAt: note.calendar_event?.scheduled_start_time ?? note.created_at ?? null,
    attendees: (note.attendees ?? [])
      .map((attendee) => attendee.name?.trim() || attendee.email?.trim() || '')
      .filter(Boolean),
    folders: (note.folder_membership ?? []).map((folder) => folder.name.trim()).filter(Boolean),
    webUrl: note.web_url ?? null,
  });
}

/** Builds the company-brain document. Shared by API and CSV paths. */
export function normalizeGranolaNote(fields: GranolaNoteFields): GranolaNormalizedNote {
  const title = fields.title?.trim() || 'Untitled Granola note';
  const occurredAt = toIsoDate(fields.occurredAt);
  const metadata: GranolaImportItemMetadata = {
    occurredAt,
    attendees: dedupe(fields.attendees),
    folders: dedupe(fields.folders),
    webUrl: fields.webUrl?.trim() || null,
  };

  const header = [
    `# ${title}`,
    occurredAt ? `Date: ${occurredAt.slice(0, 10)}` : null,
    metadata.attendees.length > 0 ? `Attendees: ${metadata.attendees.join(', ')}` : null,
    metadata.folders.length > 0 ? `Folders: ${metadata.folders.join(', ')}` : null,
    metadata.webUrl ? `Source: Granola (${metadata.webUrl})` : 'Source: Granola',
  ].filter((line): line is string => line !== null);

  const sections = [
    fields.summary?.trim() ? `## Summary\n\n${fields.summary.trim()}` : null,
    fields.privateNotes?.trim() ? `## Private notes\n\n${fields.privateNotes.trim()}` : null,
  ].filter((section): section is string => section !== null);

  return {
    externalId: fields.externalId,
    title,
    content: [header.join('\n'), ...sections].join('\n\n'),
    metadata,
  };
}

export function hasImportableBody(note: GranolaNormalizedNote): boolean {
  return note.content.includes('\n## ');
}

export function granolaSourceRef(externalId: string): string {
  return `${GRANOLA_SOURCE_REF_PREFIX}${externalId}`;
}

export function granolaTags(note: GranolaNormalizedNote): string[] {
  return ['granola', ...note.metadata.folders];
}

function pickText(...candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    if (candidate?.trim()) return candidate;
  }
  return null;
}

function toIsoDate(value: string | null): string | null {
  if (!value?.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
