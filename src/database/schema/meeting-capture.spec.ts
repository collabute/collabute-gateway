import { getTableConfig } from 'drizzle-orm/pg-core';
import {
  meetingCaptureArtifactStatusEnum,
  meetingCaptureArtifactTypeEnum,
  meetingCaptureAttemptStatusEnum,
  meetingCaptureCommandStatusEnum,
  meetingCaptureCommandActorKindEnum,
  meetingCaptureCommandTargetKindEnum,
  meetingCaptureCommandTypeEnum,
  meetingCapturePlatformEnum,
  meetingCapturePolicyScopeEnum,
  meetingCaptureSessionStatusEnum,
  transcriptionSourceEnum,
} from './enums';
import {
  meetingCaptureArtifacts,
  meetingCaptureAttempts,
  meetingCaptureCommands,
  meetingCaptureConsentReceipts,
  meetingCapturePolicies,
  meetingCaptureSessions,
  meetingCaptureUsageEvents,
  meetingCaptureWebhookEvents,
  meetingNotes,
} from './meeting-capture';
import { calendarEvents } from './calendar';
import { transcriptionSegments, transcriptions } from './transcriptions';
import { meetings } from './meetings';

describe('meeting capture schema contracts', () => {
  it('matches the normalized provider contract while retaining UNKNOWN states', () => {
    expect(meetingCapturePlatformEnum.enumValues).toEqual(['GOOGLE_MEET', 'ZOOM']);
    expect(meetingCaptureSessionStatusEnum.enumValues).toEqual([
      'REQUESTED',
      'SCHEDULED',
      'DISPATCHING',
      'ACTIVE',
      'PROCESSING',
      'COMPLETED',
      'PARTIAL',
      'CANCEL_REQUESTED',
      'CANCELLED',
      'FAILED',
    ]);
    expect(meetingCaptureAttemptStatusEnum.enumValues).toContain('UNKNOWN');
    expect(meetingCaptureArtifactTypeEnum.enumValues).toContain('UNKNOWN');
    expect(meetingCaptureArtifactStatusEnum.enumValues).toContain('UNKNOWN');
    expect(transcriptionSourceEnum.enumValues).toContain('RECALL_CANONICAL');
    expect(meetingCapturePolicyScopeEnum.enumValues).toEqual(['ORGANIZATION', 'USER']);
    expect(meetingCaptureCommandTypeEnum.enumValues).toEqual([
      'PLAN',
      'CANCEL',
      'RETRY',
      'REJOIN',
      'RECONCILE',
      'DELETE_VENDOR_MEDIA',
    ]);
    expect(meetingCaptureCommandStatusEnum.enumValues).toEqual([
      'PENDING',
      'RETRY_PENDING',
      'PROCESSING',
      'SUCCEEDED',
      'DEAD_LETTERED',
      'CANCELLED',
    ]);
    expect(meetingCaptureCommandTargetKindEnum.enumValues).toEqual([
      'MANUAL',
      'CALENDAR',
      'SESSION',
      'GLOBAL',
    ]);
    expect(meetingCaptureCommandActorKindEnum.enumValues).toEqual(['SYSTEM', 'USER']);
  });

  it('defines every capture aggregate and audit table', () => {
    expect(
      [
        meetingCapturePolicies,
        meetingCaptureConsentReceipts,
        meetingCaptureSessions,
        meetingCaptureCommands,
        meetingCaptureAttempts,
        meetingCaptureWebhookEvents,
        meetingCaptureArtifacts,
        meetingCaptureUsageEvents,
        meetingNotes,
      ].map((table) => getTableConfig(table).name),
    ).toEqual([
      'meeting_capture_policies',
      'meeting_capture_consent_receipts',
      'meeting_capture_sessions',
      'meeting_capture_commands',
      'meeting_capture_attempts',
      'meeting_capture_webhook_events',
      'meeting_capture_artifacts',
      'meeting_capture_usage_events',
      'meeting_notes',
    ]);
  });

  it('supports one organization default and one optimistic user policy override', () => {
    const policies = getTableConfig(meetingCapturePolicies);
    expect(policies.columns.find((column) => column.name === 'user_id')?.notNull).toBe(false);
    expect(policies.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['scope', 'version']),
    );
    expect(policies.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'capture_policies_org_default_uidx',
        'capture_policies_org_user_override_uidx',
      ]),
    );
    expect(policies.checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'capture_policies_scope_user_check',
        'capture_policies_version_check',
      ]),
    );
  });

  it('defines a tenant-fenced idempotent command outbox with lease worker indexes', () => {
    const commands = getTableConfig(meetingCaptureCommands);
    expect(commands.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'capture_commands_session_tenant_fk',
        'capture_commands_calendar_tenant_fk',
      ]),
    );
    expect(commands.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'capture_commands_org_idempotency_uidx',
        'capture_commands_worker_ready_idx',
        'capture_commands_lease_recovery_idx',
      ]),
    );
    expect(commands.checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'capture_commands_fingerprint_check',
        'capture_commands_attempt_check',
        'capture_commands_lease_generation_check',
        'capture_commands_processing_lease_check',
        'capture_commands_payload_version_check',
        'capture_commands_payload_object_check',
        'capture_commands_processed_status_check',
        'capture_commands_error_code_check',
        'capture_commands_idempotency_key_check',
        'capture_commands_actor_check',
        'capture_commands_cancel_actor_check',
        'capture_commands_bot_execution_shape_check',
      ]),
    );
    expect(commands.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'actor_kind',
        'actor_user_id_snapshot',
        'actor_membership_id_snapshot',
        'bot_execution_kind',
      ]),
    );
    expect(commands.foreignKeys.map((key) => key.getName()).join(' ')).not.toContain('actor');
  });

  it('allows processing and terminal command states while defaulting queued work', () => {
    const commands = getTableConfig(meetingCaptureCommands);
    const nextRunAt = commands.columns.find((column) => column.name === 'next_run_at');

    // PENDING rows receive a ready time by default, while PROCESSING and terminal
    // rows can satisfy the status check by explicitly clearing next_run_at.
    expect(nextRunAt?.notNull).toBe(false);
    expect(nextRunAt?.hasDefault).toBe(true);
    expect(commands.checks.map((constraint) => constraint.name)).toContain(
      'capture_commands_processed_status_check',
    );
  });

  it('requires monotonic material versions for soft calendar cancellation', () => {
    expect(getTableConfig(calendarEvents).checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'calendar_events_material_change_version_check',
        'calendar_events_soft_cancellation_check',
      ]),
    );
  });

  it('keeps vendor/provider values as forward-compatible text with validation checks', () => {
    for (const table of [
      meetingCapturePolicies,
      meetingCaptureSessions,
      meetingCaptureAttempts,
      meetingCaptureWebhookEvents,
      meetingCaptureArtifacts,
    ]) {
      const config = getTableConfig(table);
      const provider = config.columns.find((column) => column.name === 'provider');
      expect(provider?.columnType).toBe('PgText');
      expect(provider?.enumValues).toBeUndefined();
      expect(config.checks.some((constraint) => constraint.name.includes('provider_check'))).toBe(
        true,
      );
    }
  });

  it('fences every cross-aggregate reference by tenant', () => {
    const sessions = getTableConfig(meetingCaptureSessions);
    const attempts = getTableConfig(meetingCaptureAttempts);
    const webhooks = getTableConfig(meetingCaptureWebhookEvents);
    const artifacts = getTableConfig(meetingCaptureArtifacts);
    const notes = getTableConfig(meetingNotes);
    const transcripts = getTableConfig(transcriptions);

    expect(sessions.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'capture_sessions_policy_tenant_fk',
        'capture_sessions_consent_tenant_fk',
        'capture_sessions_calendar_tenant_fk',
        'capture_sessions_meeting_tenant_fk',
      ]),
    );

    expect(attempts.foreignKeys.map((key) => key.getName())).toContain(
      'capture_attempts_session_tenant_fk',
    );
    expect(attempts.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'capture_attempts_session_bot_occurrence_tenant_fk',
        'capture_attempts_bot_authority_fence_tenant_fk',
      ]),
    );
    expect(attempts.checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'capture_attempts_bot_authority_binding_check',
        'capture_attempts_provider_metadata_secret_check',
      ]),
    );
    expect(webhooks.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'capture_webhooks_session_tenant_fk',
        'capture_webhooks_attempt_tenant_fk',
      ]),
    );
    expect(webhooks.indexes.map((index) => index.config.name)).toContain(
      'capture_webhooks_provider_event_uidx',
    );
    expect(artifacts.indexes.map((index) => index.config.name)).toContain(
      'capture_artifacts_provider_artifact_uidx',
    );
    expect(artifacts.foreignKeys.map((key) => key.getName())).toContain(
      'capture_artifacts_webhook_tenant_fk',
    );
    expect(notes.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'meeting_notes_meeting_tenant_fk',
        'meeting_notes_capture_session_tenant_fk',
      ]),
    );
    expect(transcripts.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'transcriptions_meeting_tenant_fk',
        'transcriptions_capture_session_tenant_fk',
      ]),
    );

    for (const parent of [meetings, calendarEvents]) {
      expect(getTableConfig(parent).indexes.some((index) => index.config.unique)).toBe(true);
    }
    for (const parent of [
      meetingCapturePolicies,
      meetingCaptureConsentReceipts,
      meetingCaptureSessions,
      meetingCaptureAttempts,
      meetingCaptureWebhookEvents,
    ]) {
      expect(
        getTableConfig(parent).uniqueConstraints.some((constraint) =>
          constraint.name?.endsWith('_id_org_unique'),
        ),
      ).toBe(true);
    }
  });

  it('persists ASK_EACH consent evidence and never cascades note deletion from a session', () => {
    const receipts = getTableConfig(meetingCaptureConsentReceipts);
    const sessions = getTableConfig(meetingCaptureSessions);
    const notes = getTableConfig(meetingNotes);

    expect(receipts.columns.find((column) => column.name === 'user_id')?.notNull).toBe(false);
    expect(sessions.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'policy_mode_snapshot',
        'policy_snapshot',
        'consent_snapshot',
        'consent_action_snapshot',
        'consent_disclosure_version',
        'consent_disclosure_sha256',
        'fatal_observed',
      ]),
    );
    expect(sessions.checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'capture_sessions_ask_each_consent_check',
        'capture_sessions_consent_snapshot_pair_check',
        'capture_sessions_consent_snapshot_integrity_check',
      ]),
    );
    expect(
      notes.foreignKeys.find((key) => key.getName() === 'meeting_notes_capture_session_tenant_fk')
        ?.onDelete,
    ).toBe('restrict');
  });

  it('supports scheduler/reconciliation queries and idempotent uncapped metering', () => {
    const recurrence = getTableConfig(calendarEvents).indexes.find(
      (index) => index.config.name === 'calendar_events_recurring_occurrence_uidx',
    );
    expect(
      recurrence?.config.columns.map((column) => ('name' in column ? column.name : undefined)),
    ).toContain('user_id');
    expect(
      getTableConfig(meetingCaptureSessions).indexes.map((index) => index.config.name),
    ).toEqual(
      expect.arrayContaining([
        'capture_sessions_scheduler_status_time_idx',
        'capture_sessions_stuck_status_updated_idx',
      ]),
    );
    expect(
      getTableConfig(meetingCaptureWebhookEvents).indexes.map((index) => index.config.name),
    ).toContain('capture_webhooks_processing_received_idx');
    expect(
      getTableConfig(meetingCaptureArtifacts).indexes.map((index) => index.config.name),
    ).toEqual(
      expect.arrayContaining([
        'capture_artifacts_status_expiry_idx',
        'capture_artifacts_reconciliation_idx',
      ]),
    );
    expect(
      getTableConfig(meetingCaptureUsageEvents).indexes.map((index) => index.config.name),
    ).toContain('capture_usage_session_event_uidx');
  });

  it('extends calendar and canonical transcript provenance contracts', () => {
    const calendarColumns = getTableConfig(calendarEvents).columns.map((column) => column.name);
    expect(calendarColumns).toEqual(
      expect.arrayContaining([
        'organizer_email',
        'organizer_is_self',
        'self_response_status',
        'event_status',
        'recurring_event_id',
        'meeting_platform',
        'material_fingerprint',
        'material_changed_at',
      ]),
    );

    const transcriptionColumns = getTableConfig(transcriptions).columns.map(
      (column) => column.name,
    );
    expect(transcriptionColumns).toEqual(
      expect.arrayContaining([
        'source',
        'provider',
        'provider_transcript_id',
        'capture_session_id',
        'provenance',
        'is_canonical',
        'organization_id',
      ]),
    );
    expect(getTableConfig(transcriptionSegments).columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'provider_segment_id',
        'provider_participant_id',
        'provider_start_at',
        'provider_end_at',
        'speaker_display_name',
        'sequence_number',
        'words',
        'is_final',
        'provider_revision',
      ]),
    );
    expect(getTableConfig(transcriptions).checks.map((constraint) => constraint.name)).toEqual(
      expect.arrayContaining([
        'transcriptions_provider_pair_check',
        'transcriptions_recall_canonical_check',
      ]),
    );
  });
});
