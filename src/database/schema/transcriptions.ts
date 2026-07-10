import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { createId } from './utils';
import { meetings } from './meetings';
import { transcriptionSourceEnum } from './enums';
import { meetingCaptureSessions } from './meeting-capture';
import { organizations } from './auth';

export interface CanonicalTranscriptProvenance {
  provider?: string;
  providerAttemptId?: string;
  providerArtifactId?: string;
  providerRecordingId?: string;
  webhookEventId?: string;
  importedAt?: string;
  raw?: Record<string, unknown>;
}

export interface TranscriptWord {
  text: string;
  startTime: number;
  endTime: number;
  confidence?: number;
  speakerId?: string;
}

export const transcriptions = pgTable(
  'transcriptions',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    fullText: text('full_text').notNull(),

    language: text('language').default('en'),
    confidence: real('confidence'),
    wordCount: integer('word_count'),
    durationSeconds: real('duration_seconds'),

    modelUsed: text('model_used'),
    source: transcriptionSourceEnum('source').notNull().default('LEGACY'),
    provider: text('provider'),
    providerTranscriptId: text('provider_transcript_id'),
    captureSessionId: text('capture_session_id'),
    provenance: jsonb('provenance').$type<CanonicalTranscriptProvenance>(),
    isCanonical: boolean('is_canonical').notNull().default(true),
    ingestedAt: timestamp('ingested_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    meetingId: text('meeting_id').notNull(),
  },
  (table) => ({
    tenantIdentityUidx: uniqueIndex('transcriptions_id_org_uidx').on(
      table.id,
      table.organizationId,
    ),
    organizationMeetingUidx: uniqueIndex('transcriptions_org_meeting_uidx').on(
      table.organizationId,
      table.meetingId,
    ),
    meetingIdIdx: index('transcriptions_meeting_id_idx').on(table.meetingId),
    captureSessionIdx: index('transcriptions_capture_session_idx').on(table.captureSessionId),
    providerTranscriptUnique: uniqueIndex('transcriptions_org_provider_transcript_uidx').on(
      table.organizationId,
      table.provider,
      table.providerTranscriptId,
    ),
    meetingTenantFk: foreignKey({
      columns: [table.meetingId, table.organizationId],
      foreignColumns: [meetings.id, meetings.organizationId],
      name: 'transcriptions_meeting_tenant_fk',
    }).onDelete('restrict'),
    captureSessionTenantFk: foreignKey({
      columns: [table.captureSessionId, table.organizationId],
      foreignColumns: [meetingCaptureSessions.id, meetingCaptureSessions.organizationId],
      name: 'transcriptions_capture_session_tenant_fk',
    }).onDelete('restrict'),
    providerPairCheck: check(
      'transcriptions_provider_pair_check',
      sql`(${table.provider} is null) = (${table.providerTranscriptId} is null)`,
    ),
    recallCanonicalCheck: check(
      'transcriptions_recall_canonical_check',
      sql`${table.source} <> 'RECALL_CANONICAL' or (${table.provider} = 'recall' and ${table.providerTranscriptId} is not null and ${table.captureSessionId} is not null and ${table.provenance} is not null and ${table.ingestedAt} is not null and ${table.isCanonical} = true)`,
    ),
  }),
);

export const transcriptionsRelations = relations(transcriptions, ({ one, many }) => ({
  meeting: one(meetings, {
    fields: [transcriptions.meetingId],
    references: [meetings.id],
  }),
  captureSession: one(meetingCaptureSessions, {
    fields: [transcriptions.captureSessionId],
    references: [meetingCaptureSessions.id],
  }),
  segments: many(transcriptionSegments),
}));

export const transcriptionSegments = pgTable(
  'transcription_segments',
  {
    id: text('id').primaryKey().$defaultFn(createId),
    text: text('text').notNull(),
    startTime: real('start_time').notNull(),
    endTime: real('end_time').notNull(),

    speakerLabel: text('speaker_label'),
    speakerId: text('speaker_id'),
    speakerDisplayName: text('speaker_display_name'),
    providerParticipantId: text('provider_participant_id'),
    providerSegmentId: text('provider_segment_id'),
    providerRevision: integer('provider_revision'),
    sequenceNumber: integer('sequence_number'),
    words: jsonb('words').$type<TranscriptWord[]>(),
    isFinal: boolean('is_final').notNull().default(true),
    confidence: real('confidence'),

    transcriptionId: text('transcription_id').notNull(),
  },
  (table) => ({
    transcriptionIdIdx: index('transcription_segments_transcription_id_idx').on(
      table.transcriptionId,
    ),
    transcriptionSequenceIdx: index('transcription_segments_transcription_sequence_idx').on(
      table.transcriptionId,
      table.sequenceNumber,
    ),
    providerSegmentUnique: uniqueIndex('transcription_segments_provider_revision_uidx').on(
      table.transcriptionId,
      table.providerSegmentId,
      table.providerRevision,
    ),
    providerRevisionPairCheck: check(
      'transcription_segments_provider_revision_pair_check',
      sql`(${table.providerSegmentId} is null) = (${table.providerRevision} is null)`,
    ),
    providerRevisionCheck: check(
      'transcription_segments_provider_revision_check',
      sql`${table.providerRevision} is null or ${table.providerRevision} >= 0`,
    ),
    finalityCheck: check(
      'transcription_segments_finality_check',
      sql`${table.isFinal} = true or ${table.providerSegmentId} is not null`,
    ),
    sequenceCheck: check(
      'transcription_segments_sequence_check',
      sql`${table.sequenceNumber} is null or ${table.sequenceNumber} >= 0`,
    ),
    timingCheck: check(
      'transcription_segments_timing_check',
      sql`${table.startTime} >= 0 and ${table.endTime} >= ${table.startTime}`,
    ),
  }),
);

export const transcriptionSegmentsRelations = relations(transcriptionSegments, ({ one }) => ({
  transcription: one(transcriptions, {
    fields: [transcriptionSegments.transcriptionId],
    references: [transcriptions.id],
  }),
}));
