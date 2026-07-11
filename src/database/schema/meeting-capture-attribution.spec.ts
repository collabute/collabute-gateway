import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getTableConfig } from 'drizzle-orm/pg-core';
import {
  assertFinalizedRecallSegmentAttribution,
  assertTranscriptIngestionLease,
  assertParticipantProviderIdentityImmutable,
  assertSegmentProviderAttributionImmutable,
  buildParticipantIdentityCorrectionTransaction,
  buildSegmentAttributionCorrectionTransaction,
  calendarExactMatchEvidence,
  captureSegmentLineageKey,
  decryptParticipantEmail,
  correctEffectiveAttribution,
  correctParticipantIdentity,
  createParticipantEmailCryptoForTest,
  deterministicUnknownParticipant,
  encryptParticipantEmail,
  exactUniqueCalendarEmailMatch,
  normalizeNullableEmail,
  normalizeRecallParticipantV111,
  normalizeRecallUtteranceV111,
  normalizedEmailHmacSha256,
  promoteCanonicalTranscriptRevision,
  publicCaptureParticipantProjection,
  purgeCaptureParticipantPii,
  resolveTranscriptRevisionReplay,
  rotateParticipantEmailEncryption,
  transcriptContentSha256,
  transitionTranscriptRevision,
  type TranscriptRevisionContract,
} from './meeting-capture-attribution.contracts';
import {
  meetingCaptureParticipantEvents,
  meetingCaptureParticipants,
  meetingCaptureTranscriptIngestionJobs,
  meetingCaptureTranscriptRevisions,
} from './meeting-capture-attribution';
import { meetingSearchChunks } from './meeting-search-chunks';
import { transcriptionSegments } from './transcriptions';

const now = new Date('2026-07-11T00:00:00.000Z');

function parsedRevision(providerRevision = 1): TranscriptRevisionContract {
  return {
    status: 'PARSED',
    providerRevision,
    contentSha256: 'a'.repeat(64),
    artifactId: 'artifact-1',
    requestedAt: new Date(now.getTime() - 3_000),
    downloadedAt: new Date(now.getTime() - 2_000),
    parsedAt: new Date(now.getTime() - 1_000),
    canonicalAt: null,
    supersededAt: null,
    failedAt: null,
    failureCode: null,
  };
}

describe('meeting capture participant attribution contracts', () => {
  it('scopes provider participant uniqueness to tenant + recording + provider identity', () => {
    const config = getTableConfig(meetingCaptureParticipants);
    const index = config.indexes.find(
      (candidate) =>
        candidate.config.name === 'capture_participants_org_provider_recording_participant_uidx',
    );
    expect(index?.config.unique).toBe(true);
    expect(index?.config.columns).toHaveLength(4);
  });

  it('models a durable bounded transcript ingestion lease without plaintext tokens', () => {
    const config = getTableConfig(meetingCaptureTranscriptIngestionJobs);
    expect(config.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'capture_transcript_ingestion_jobs_worker_ready_idx',
        'capture_transcript_ingestion_jobs_lease_recovery_idx',
      ]),
    );
    expect(() =>
      assertTranscriptIngestionLease({
        status: 'LEASED',
        attemptCount: 1,
        maxAttempts: 10,
        leaseGeneration: 1,
        leaseTokenSha256: 'a'.repeat(64),
        leaseExpiresAt: new Date(now.getTime() + 30_000),
        nextRunAt: null,
        completedAt: null,
        deadLetteredAt: null,
        lastErrorCode: null,
      }),
    ).not.toThrow();
    expect(() =>
      assertTranscriptIngestionLease({
        status: 'COMPLETED',
        attemptCount: 1,
        maxAttempts: 10,
        leaseGeneration: 1,
        leaseTokenSha256: 'a'.repeat(64),
        leaseExpiresAt: new Date(now.getTime() + 30_000),
        nextRunAt: null,
        completedAt: new Date(),
        deadLetteredAt: null,
        lastErrorCode: null,
      }),
    ).toThrow(/lease/);
    expect(() =>
      assertTranscriptIngestionLease({
        status: 'PENDING',
        attemptCount: 10,
        maxAttempts: 10,
        leaseGeneration: 10,
        leaseTokenSha256: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(now.getTime() + 30_000),
        completedAt: null,
        deadLetteredAt: null,
        lastErrorCode: 'customer@example.com',
      }),
    ).toThrow(/lease/);
    expect(() =>
      assertTranscriptIngestionLease({
        status: 'COMPLETED',
        attemptCount: 1,
        maxAttempts: 10,
        leaseGeneration: 1,
        leaseTokenSha256: null,
        leaseExpiresAt: null,
        nextRunAt: new Date(now.getTime() + 30_000),
        completedAt: new Date(),
        deadLetteredAt: null,
        lastErrorCode: null,
      }),
    ).toThrow(/lease/);
    const migration = readFileSync('drizzle/0079_wooden_next_avengers.sql', 'utf8');
    expect(migration).toContain('EXCEPTION WHEN duplicate_object THEN null');
    expect(migration).toContain('JOIN pg_class t ON t.oid=c.conrelid');
    expect(migration).toContain("t.relname='meeting_capture_transcript_ingestion_jobs'");
  });

  it('does not collapse two devices that share one email', () => {
    const first = normalizeRecallParticipantV111(
      { id: 'device-a', name: 'A', email: 'same@example.com' },
      'GOOGLE_MEET',
    );
    const second = normalizeRecallParticipantV111(
      { id: 'device-b', name: 'A', email: 'same@example.com' },
      'GOOGLE_MEET',
    );
    expect(first.email).toBe(second.email);
    expect(first.providerParticipantId).not.toBe(second.providerParticipantId);
  });

  it('retains nullable email as null and uses a tenant-keyed HMAC for equality', () => {
    const secret = 's'.repeat(32);
    expect(normalizeNullableEmail(null)).toBeNull();
    expect(normalizedEmailHmacSha256(null, 'org-1', secret)).toBeNull();
    const digest = normalizedEmailHmacSha256(' PERSON@Example.com ', 'org-1', secret);
    expect(digest).toBe(
      createHmac('sha256', secret).update('org-1\u0000person@example.com').digest('hex'),
    );
    expect(normalizedEmailHmacSha256('person@example.com', 'org-2', secret)).not.toBe(digest);
  });

  it('strictly bounds Recall v1.11 participant data and rejects PII in extra_data', () => {
    expect(
      normalizeRecallParticipantV111(
        { id: 'p-1', name: 'Person', is_host: true, extra_data: { role: 'host' } },
        'ZOOM',
      ),
    ).toMatchObject({ providerParticipantId: 'p-1', isHost: true, email: null });
    expect(() =>
      normalizeRecallParticipantV111(
        { id: 'p-1', extra_data: { email_address: 'person@example.com' } },
        'ZOOM',
      ),
    ).toThrow(/not allowed/);
    expect(
      normalizeRecallParticipantV111({ id: 'p-1', name: 'person@example.com' }, 'ZOOM').displayName,
    ).toBeNull();
    expect(() =>
      normalizeRecallParticipantV111(
        { id: 'p-1', extra_data: { role: 'person@example.com' } },
        'ZOOM',
      ),
    ).toThrow(/string is invalid/);
    expect(() =>
      normalizeRecallParticipantV111(
        { id: 'p-1', extra_data: { role: { nested: 'secret-token' } } },
        'ZOOM',
      ),
    ).toThrow(/value is invalid/);
    expect(() => normalizeRecallParticipantV111({ id: 'p-1', unknown: true }, 'ZOOM')).toThrow(
      /unsupported/,
    );
  });

  it('encrypts normalized email with versioned AES-256-GCM and rejects tamper/wrong keys', () => {
    const context = {
      organizationId: 'org-1',
      provider: 'recall',
      providerRecordingId: 'recording-1',
      providerParticipantId: 'participant-1',
    };
    const key1 = Buffer.alloc(32, 1);
    const key2 = Buffer.alloc(32, 2);
    const deterministicCrypto = createParticipantEmailCryptoForTest(() => Buffer.alloc(12, 7));
    const envelope = deterministicCrypto.encrypt({
      email: ' Person@Example.com ',
      keyVersion: 1,
      key: key1,
      context,
    });
    expect(envelope).toMatch(/^aead1\.1\./);
    expect(envelope).not.toContain('@');
    expect(decryptParticipantEmail({ envelope, keyVersion: 1, key: key1, context })).toBe(
      'person@example.com',
    );
    expect(() => decryptParticipantEmail({ envelope, keyVersion: 1, key: key2, context })).toThrow(
      /authentication/,
    );
    const relabeled = envelope.replace(/^aead1\.1\./, 'aead1.2.');
    expect(() =>
      decryptParticipantEmail({ envelope: relabeled, keyVersion: 2, key: key1, context }),
    ).toThrow(/authentication/);
    const tamperedParts = envelope.split('.');
    tamperedParts[3] = `${tamperedParts[3][0] === 'A' ? 'B' : 'A'}${tamperedParts[3].slice(1)}`;
    expect(() =>
      decryptParticipantEmail({
        envelope: tamperedParts.join('.'),
        keyVersion: 1,
        key: key1,
        context,
      }),
    ).toThrow(/authentication/);
    const rotated = rotateParticipantEmailEncryption({
      envelope,
      currentKeyVersion: 1,
      currentKey: key1,
      nextKeyVersion: 2,
      nextKey: key2,
      context,
    });
    expect(decryptParticipantEmail({ envelope: rotated, keyVersion: 2, key: key2, context })).toBe(
      'person@example.com',
    );
    expect(
      encryptParticipantEmail({
        email: 'person@example.com',
        keyVersion: 1,
        key: key1,
        context,
      }),
    ).not.toBe(
      encryptParticipantEmail({
        email: 'person@example.com',
        keyVersion: 1,
        key: key1,
        context,
      }),
    );
  });

  it('normalizes bounded utterances with stable source ordinal', () => {
    expect(
      normalizeRecallUtteranceV111({
        id: 'u-1',
        participant_id: 'p-1',
        text: 'Hello',
        start_timestamp: 1,
        end_timestamp: 2,
        source_ordinal: 0,
        is_final: true,
      }),
    ).toMatchObject({ providerParticipantId: 'p-1', sourceOrdinal: 0, text: 'Hello' });
  });

  it('matches calendar identity only for exactly one email HMAC and never fuzzily', () => {
    const candidates = [
      { id: 'a', normalizedEmailHmacSha256: 'a'.repeat(64) },
      { id: 'b', normalizedEmailHmacSha256: 'b'.repeat(64) },
    ];
    expect(exactUniqueCalendarEmailMatch('a'.repeat(64), candidates)?.id).toBe('a');
    expect(exactUniqueCalendarEmailMatch('c'.repeat(64), candidates)).toBeNull();
    expect(
      exactUniqueCalendarEmailMatch('a'.repeat(64), [...candidates, candidates[0]]),
    ).toBeNull();
  });

  it('creates deterministic recording-scoped UNKNOWN participant identities', () => {
    const input = {
      organizationId: 'org-1',
      provider: 'recall',
      providerRecordingId: 'recording-1',
      speakerCluster: 'speaker-4',
    };
    expect(deterministicUnknownParticipant(input)).toEqual(deterministicUnknownParticipant(input));
    expect(
      deterministicUnknownParticipant({ ...input, providerRecordingId: 'recording-2' }),
    ).not.toEqual(deterministicUnknownParticipant(input));
  });

  it('builds stable lineage and content hashes without participant PII', () => {
    expect(
      captureSegmentLineageKey({
        providerRecordingId: 'r-1',
        providerTranscriptId: 't-1',
        providerUtteranceId: 'u-1',
        sourceOrdinal: 4,
      }),
    ).toMatch(/^[0-9a-f]{64}$/);
    expect(transcriptContentSha256('canonical transcript')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('enforces effective correction CAS while preserving provider attribution separately', () => {
    const current = {
      participantId: 'provider-participant',
      source: 'PROVIDER_PARTICIPANT_ID' as const,
      confidence: 0.8,
      version: 2,
    };
    expect(
      correctEffectiveAttribution(current, {
        expectedVersion: 2,
        participantId: 'corrected-participant',
        source: 'USER_OVERRIDE',
        confidence: 1,
        reason: 'Confirmed by meeting owner',
      }),
    ).toMatchObject({ participantId: 'corrected-participant', version: 3 });
    expect(() =>
      correctEffectiveAttribution(current, {
        expectedVersion: 1,
        participantId: 'other',
        source: 'USER_OVERRIDE',
        confidence: 1,
        reason: 'Confirmed by meeting owner',
      }),
    ).toThrow(/CAS/);
  });

  it('enforces participant identity correction CAS without raw email state', () => {
    const current = {
      displayName: 'Old name',
      emailEncrypted: null,
      emailEncryptionKeyVersion: null,
      normalizedEmailHmacSha256: null,
      matchedUserId: null,
      matchedMembershipId: null,
      emailSource: 'NONE' as const,
      emailConfidence: null,
      emailVerifiedAt: null,
      emailMatchEvidenceSha256: null,
      isUnknown: false,
      version: 1,
    };
    const envelope = `aead1.2.${'A'.repeat(16)}.${'B'.repeat(20)}.${'C'.repeat(22)}`;
    expect(
      correctParticipantIdentity(current, {
        expectedVersion: 1,
        displayName: 'Correct name',
        emailEncrypted: envelope,
        emailEncryptionKeyVersion: 2,
        normalizedEmailHmacSha256: 'a'.repeat(64),
        matchedUserId: 'user-1',
        matchedMembershipId: 'member-1',
        emailSource: 'USER_OVERRIDE',
        emailConfidence: 1,
        emailVerifiedAt: now,
        emailMatchEvidenceSha256: null,
        reason: 'Confirmed by participant',
      }),
    ).toMatchObject({ displayName: 'Correct name', version: 2 });
    expect(() =>
      correctParticipantIdentity(current, {
        expectedVersion: 0,
        displayName: null,
        emailEncrypted: null,
        emailEncryptionKeyVersion: null,
        normalizedEmailHmacSha256: null,
        matchedUserId: null,
        matchedMembershipId: null,
        emailSource: 'NONE',
        emailConfidence: null,
        emailVerifiedAt: null,
        emailMatchEvidenceSha256: null,
        reason: 'Remove incorrect identity',
      }),
    ).toThrow(/CAS/);
  });

  it('requires participant lineage for finalized Recall segments but permits legacy rows', () => {
    expect(() =>
      assertFinalizedRecallSegmentAttribution({
        source: 'RECALL_CANONICAL',
        isFinal: true,
        captureTranscriptRevisionId: 'revision-1',
        providerCaptureParticipantId: null,
        effectiveCaptureParticipantId: null,
        lineageKeySha256: 'a'.repeat(64),
        sourceOrdinal: 0,
      }),
    ).toThrow(/requires complete/);
    expect(() =>
      assertFinalizedRecallSegmentAttribution({
        source: 'LEGACY',
        isFinal: true,
        captureTranscriptRevisionId: null,
        providerCaptureParticipantId: null,
        effectiveCaptureParticipantId: null,
        lineageKeySha256: null,
        sourceOrdinal: null,
      }),
    ).not.toThrow();
  });

  it('supports revision download/parse/canonical/supersede lifecycle', () => {
    const pending: TranscriptRevisionContract = {
      ...parsedRevision(),
      status: 'PENDING',
      contentSha256: null,
      artifactId: null,
      downloadedAt: null,
      parsedAt: null,
    };
    const downloaded = transitionTranscriptRevision(pending, {
      to: 'DOWNLOADED',
      at: new Date(now.getTime() + 1_000),
      contentSha256: 'c'.repeat(64),
      artifactId: 'artifact-1',
    });
    const parsed = transitionTranscriptRevision(downloaded, {
      to: 'PARSED',
      at: new Date(now.getTime() + 2_000),
    });
    expect(
      promoteCanonicalTranscriptRevision(parsed, null, new Date(now.getTime() + 3_000)).candidate
        .status,
    ).toBe('CANONICAL');
  });

  it('rejects late revision promotion and conflicting replays', () => {
    const current = {
      ...parsedRevision(5),
      status: 'CANONICAL' as const,
      canonicalAt: now,
    };
    expect(() => promoteCanonicalTranscriptRevision(parsedRevision(4), current, now)).toThrow(
      /Late/,
    );
    expect(() =>
      resolveTranscriptRevisionReplay(
        { providerRevision: 2, contentSha256: 'a'.repeat(64) },
        { providerRevision: 2, contentSha256: 'b'.repeat(64) },
      ),
    ).toThrow(/conflicts/);
  });

  it('purges email and extraData while keeping pseudonymous participant identity', () => {
    const participant = {
      id: 'participant-1',
      displayName: 'Person',
      emailEncrypted: 'ciphertext',
      emailEncryptionKeyVersion: 1,
      normalizedEmailHmacSha256: 'a'.repeat(64),
      emailSource: 'CALENDAR_EXACT' as const,
      emailConfidence: 1,
      emailVerifiedAt: now,
      emailMatchEvidenceSha256: 'b'.repeat(64),
      extraData: { role: 'guest' },
      piiPurgedAt: null,
      piiRetentionExpiresAt: new Date(now.getTime() - 1),
    };
    expect(purgeCaptureParticipantPii(participant, now)).toMatchObject({
      id: 'participant-1',
      emailEncrypted: null,
      displayName: null,
      normalizedEmailHmacSha256: null,
      emailMatchEvidenceSha256: null,
      extraData: null,
      piiPurgedAt: now,
    });
  });

  it('keeps public participant projections and search schema free of email fields', () => {
    expect(
      publicCaptureParticipantProjection({
        id: 'p-1',
        displayName: 'Person',
        platform: 'ZOOM',
        isHost: false,
      }),
    ).toEqual({ id: 'p-1', displayName: 'Person', platform: 'ZOOM', isHost: false });
    expect(
      publicCaptureParticipantProjection({
        id: 'p-2',
        displayName: 'person@example.com',
        platform: 'ZOOM',
        isHost: null,
      }).displayName,
    ).toBeNull();
    expect(getTableConfig(meetingSearchChunks).columns.map((column) => column.name)).not.toEqual(
      expect.arrayContaining(['email', 'email_encrypted', 'normalized_email_hmac_sha256']),
    );
  });

  it('has replay/order, one-canonical, lineage and large-table access indexes', () => {
    const eventNames = getTableConfig(meetingCaptureParticipantEvents).indexes.map(
      (index) => index.config.name,
    );
    expect(eventNames).toEqual(
      expect.arrayContaining([
        'capture_participant_events_provider_event_uidx',
        'capture_participant_events_fingerprint_uidx',
        'capture_participant_events_participant_order_idx',
        'capture_participant_events_session_order_idx',
      ]),
    );
    const eventIndexes = getTableConfig(meetingCaptureParticipantEvents).indexes;
    const providerReplay = eventIndexes.find(
      (index) => index.config.name === 'capture_participant_events_provider_event_uidx',
    );
    expect(
      providerReplay?.config.columns.map((column) => ('name' in column ? column.name : null)),
    ).toEqual(['organization_id', 'attempt_id', 'provider_recording_id', 'provider_event_id']);
    const participantOrder = eventIndexes.find(
      (index) => index.config.name === 'capture_participant_events_participant_order_idx',
    );
    expect(
      participantOrder?.config.columns.map((column) => ('name' in column ? column.name : null)),
    ).toEqual([
      'organization_id',
      'attempt_id',
      'provider_recording_id',
      'participant_id',
      'occurred_at',
      'source_ordinal',
      'provider_revision',
      'id',
    ]);
    expect(
      getTableConfig(meetingCaptureTranscriptRevisions).indexes.map((index) => index.config.name),
    ).toEqual(expect.arrayContaining(['capture_transcript_revisions_one_canonical_uidx']));
    expect(getTableConfig(transcriptionSegments).indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'transcription_segments_revision_lineage_uidx',
        'transcription_segments_capture_session_order_idx',
        'transcription_segments_effective_participant_time_idx',
      ]),
    );
  });

  it('builds atomic correction update+audit contracts and proves unique calendar matches', () => {
    const hmac = 'a'.repeat(64);
    const candidates = [
      {
        organizationId: 'org-1',
        userId: 'user-1',
        membershipId: 'member-1',
        normalizedEmailHmacSha256: hmac,
      },
    ];
    const evidence = calendarExactMatchEvidence(hmac, candidates);
    expect(evidence?.candidate.membershipId).toBe('member-1');
    const current = {
      displayName: 'Person',
      emailEncrypted: null,
      emailEncryptionKeyVersion: null,
      normalizedEmailHmacSha256: null,
      matchedUserId: null,
      matchedMembershipId: null,
      emailSource: 'NONE' as const,
      emailConfidence: null,
      emailVerifiedAt: null,
      emailMatchEvidenceSha256: null,
      isUnknown: false,
      version: 1,
    };
    const envelope = `aead1.2.${'A'.repeat(16)}.${'B'.repeat(20)}.${'C'.repeat(22)}`;
    const transaction = buildParticipantIdentityCorrectionTransaction({
      participantId: 'participant-1',
      organizationId: 'org-1',
      captureSessionId: 'session-1',
      captureAttemptId: 'attempt-1',
      providerRecordingId: 'recording-1',
      current,
      correction: {
        expectedVersion: 1,
        displayName: 'Person',
        emailEncrypted: envelope,
        emailEncryptionKeyVersion: 2,
        normalizedEmailHmacSha256: hmac,
        matchedUserId: 'user-1',
        matchedMembershipId: 'member-1',
        emailSource: 'CALENDAR_EXACT',
        emailConfidence: 1,
        emailVerifiedAt: now,
        emailMatchEvidenceSha256: evidence?.evidenceSha256 ?? null,
        reason: 'Exact calendar identity match',
      },
      calendarCandidates: candidates,
      actorUserIdSnapshot: 'actor-1',
      actorMembershipIdSnapshot: 'actor-member-1',
      auditId: 'audit-1',
    });
    expect(transaction).toMatchObject({ expectedVersion: 1, update: { version: 2 } });
    expect(transaction.audit).toMatchObject({ resultingVersion: 2, attemptId: 'attempt-1' });

    const segmentTransaction = buildSegmentAttributionCorrectionTransaction({
      segmentId: 'segment-1',
      organizationId: 'org-1',
      captureSessionId: 'session-1',
      captureAttemptId: 'attempt-1',
      providerRecordingId: 'recording-1',
      current: {
        participantId: 'provider-participant',
        source: 'PROVIDER_PARTICIPANT_ID',
        confidence: 0.8,
        version: 1,
      },
      correction: {
        expectedVersion: 1,
        participantId: 'effective-participant',
        source: 'USER_OVERRIDE',
        confidence: 1,
        reason: 'Confirmed by meeting owner',
      },
      actorUserIdSnapshot: 'actor-1',
      actorMembershipIdSnapshot: 'actor-member-1',
      auditId: 'segment-audit-1',
    });
    expect(segmentTransaction.audit).toMatchObject({ resultingVersion: 2 });
  });

  it('rejects provider identity, recording lineage and provider attribution mutation', () => {
    const participant = {
      organizationId: 'org-1',
      sessionId: 'session-1',
      attemptId: 'attempt-1',
      provider: 'recall',
      providerRecordingId: 'recording-1',
      providerParticipantId: 'participant-1',
      isUnknown: false,
    };
    expect(() =>
      assertParticipantProviderIdentityImmutable(participant, {
        ...participant,
        providerRecordingId: 'recording-2',
      }),
    ).toThrow(/immutable/);
    const attribution = {
      captureTranscriptRevisionId: 'revision-1',
      captureAttemptId: 'attempt-1',
      providerRecordingId: 'recording-1',
      lineageKeySha256: 'a'.repeat(64),
      sourceOrdinal: 0,
      providerCaptureParticipantId: 'participant-1',
      providerAttributionSource: 'PROVIDER_PARTICIPANT_ID' as const,
      providerAttributionConfidence: 1,
    };
    expect(() =>
      assertSegmentProviderAttributionImmutable(attribution, {
        ...attribution,
        providerCaptureParticipantId: 'participant-2',
      }),
    ).toThrow(/immutable/);
  });

  it('uses tenant/session composite foreign keys throughout attribution lineage', () => {
    expect(
      getTableConfig(meetingCaptureParticipants).foreignKeys.map((fk) => fk.getName()),
    ).toEqual(
      expect.arrayContaining([
        'capture_participants_session_tenant_fk',
        'capture_participants_attempt_session_tenant_fk',
        'capture_participants_matched_membership_tenant_fk',
      ]),
    );
    expect(
      getTableConfig(meetingCaptureTranscriptRevisions).foreignKeys.map((fk) => fk.getName()),
    ).toEqual(
      expect.arrayContaining([
        'capture_transcript_revisions_session_tenant_fk',
        'capture_transcript_revisions_attempt_session_tenant_fk',
        'capture_transcript_revisions_artifact_tenant_fk',
      ]),
    );
    expect(getTableConfig(transcriptionSegments).foreignKeys.map((fk) => fk.getName())).toEqual(
      expect.arrayContaining([
        'transcription_segments_transcription_capture_tenant_fk',
        'transcription_segments_revision_tenant_fk',
        'transcription_segments_provider_participant_tenant_fk',
        'transcription_segments_effective_participant_tenant_fk',
      ]),
    );
  });

  it('keeps 0078 retry-safe and asserts partial-null lineage before backfill mutation', () => {
    const migration = readFileSync('drizzle/0078_loving_korg.sql', 'utf8');
    const assertion = migration.indexOf('0078 preexisting transcription segment lineage mismatch');
    const update = migration.indexOf('UPDATE "transcription_segments" segment');
    expect(assertion).toBeGreaterThan(0);
    expect(update).toBeGreaterThan(assertion);
    expect(migration).toContain(
      'segment."organization_id" IS NOT NULL AND segment."organization_id" IS DISTINCT FROM transcription."organization_id"',
    );
    expect(migration).toContain(
      'IS DISTINCT FROM (revision."organization_id",revision."session_id",revision."attempt_id",revision."provider_recording_id")',
    );
    expect(migration).not.toContain(
      'segment."capture_attempt_id" IS NOT NULL AND segment."capture_attempt_id" IS DISTINCT FROM transcription."capture_attempt_id"',
    );
    expect(migration).toMatch(/FROM pg_constraint c\s+JOIN pg_class t ON t\.oid\s*=\s*c\.conrelid/);
    expect(migration).toContain('capture_participant_audit_guard_trg');
    expect(migration).toContain('capture_segment_audit_guard_trg');
    expect(migration).toContain('capture_revision_update_guard_trg');
    expect(migration).not.toMatch(/FROM pg_constraint\s+WHERE conname/);
    expect(migration).toContain(
      "t.relname='meeting_capture_participants' AND c.conname = 'capture_participants_session_tenant_fk'",
    );
    expect(migration).toContain(
      "t.relname='transcription_segments' AND c.conname = 'transcription_segments_revision_tenant_fk'",
    );
    expect(migration).toContain("capture_revision_link_state='CURRENT_CANONICAL'");
    expect(migration).toContain(
      '"transcriptions"."capture_revision_link_state" = \'CURRENT_CANONICAL\'',
    );
    expect(migration).toContain('capture_transcript_revision_id=candidate.id');
    expect(migration).not.toContain(
      "UPDATE transcriptions SET capture_revision_link_state='HISTORICAL'",
    );
    expect(migration).toContain(
      'calculated_content_sha256 IS DISTINCT FROM candidate.content_sha256',
    );
    expect(migration).toContain(
      'FOREIGN KEY ("transcription_id","organization_id","capture_session_id") REFERENCES "public"."transcriptions"',
    );
    expect(migration).toContain(
      String.raw`'^aead1\.[1-9][0-9]*\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'`,
    );
    expect(migration).not.toContain(
      `'^aead1.[1-9][0-9]*.[A-Za-z0-9_-]{16}.[A-Za-z0-9_-]+.[A-Za-z0-9_-]{22}$'`,
    );
  });
});
