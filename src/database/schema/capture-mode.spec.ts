import { getTableName } from 'drizzle-orm';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import {
  CAPTURE_HEARTBEAT_INTERVAL_MS,
  CAPTURE_OCCURRENCE_BUCKET_MS,
  CAPTURE_OWNERSHIP_LEASE_MS,
  CAPTURE_OWNERSHIP_RECOVERY_GRACE_MS,
  DEFAULT_CAPTURE_MODE_CONTROLS,
  DEFAULT_CAPTURE_PREFERENCE,
  activateCaptureOwnership,
  assertCaptureCommandOwnershipFence,
  assertCaptureOwnershipAuditReason,
  assertCaptureOwnershipTransition,
  canonicalCaptureOccurrenceIdentity,
  claimCaptureOwnership,
  createCaptureClientSessionProvenance,
  defaultCapturePreferenceForMembership,
  hashCaptureClientSessionSid,
  hashCaptureInstallationId,
  heartbeatCaptureOwnership,
  nextCapturePreferenceVersion,
  releaseCaptureOwnership,
  recoverCaptureOwnership,
  recoverCaptureOwnershipAtomically,
  resolveCaptureClientSessionProvenance,
  resolvePreferredCaptureMode,
  revokeCaptureClientSessionProvenance,
  rotateCaptureClientSessionProvenance,
} from './meeting-capture.contracts';
import {
  browserCompanionInstallations,
  meetingCaptureClientSessions,
  meetingCaptureModeControls,
  meetingCaptureOccurrenceCalendarEvents,
  meetingCaptureOccurrences,
  meetingCapturePreferences,
} from './capture-mode';
import {
  meetingCaptureCommands,
  meetingCaptureOwnershipEvents,
  meetingCaptureOwnerships,
  meetingCaptureSessions,
} from './meeting-capture';
import { meetings } from './meetings';
import {
  meetingCaptureDecisionSourceEnum,
  meetingCaptureOwnerModeEnum,
  meetingCaptureOwnershipStateEnum,
  meetingCapturePreferredModeEnum,
  meetingCaptureSurfaceEnum,
} from './enums';

const token = 'opaque-ownership-token-that-is-long-enough';
const now = new Date('2026-07-11T12:00:00.000Z');

describe('capture mode schema', () => {
  it('permits calendar automation at the control layer', () => {
    expect(DEFAULT_CAPTURE_MODE_CONTROLS.allowCalendarAutomation).toBe(true);
    expect(
      resolvePreferredCaptureMode({
        surface: 'AUTOMATION',
        controls: DEFAULT_CAPTURE_MODE_CONTROLS,
        cohortKey: 'calendar-automation-user-1',
      }),
    ).toMatchObject({ mode: 'BOT', decisionSource: 'ORGANIZATION_POLICY' });
  });

  it('keeps desktop capture local by default while permitting an opted-in bot policy', () => {
    expect(DEFAULT_CAPTURE_MODE_CONTROLS.allowDesktopBot).toBe(true);
    expect(DEFAULT_CAPTURE_MODE_CONTROLS.desktopBotRolloutPercent).toBe(100);
    expect(
      resolvePreferredCaptureMode({
        surface: 'DESKTOP',
        controls: DEFAULT_CAPTURE_MODE_CONTROLS,
        cohortKey: 'desktop-default-user-1',
      }),
    ).toMatchObject({ mode: 'LOCAL_SYSTEM_AUDIO', decisionSource: 'SURFACE_DEFAULT' });
  });

  it('exports the stable selection and ownership enum vocabulary', () => {
    expect(meetingCapturePreferredModeEnum.enumValues).toEqual([
      'BOT',
      'LOCAL_SYSTEM_AUDIO',
      'DISABLED',
    ]);
    expect(meetingCaptureSurfaceEnum.enumValues).toEqual([
      'WEB',
      'DESKTOP',
      'BROWSER_EXTENSION',
      'AUTOMATION',
      'LEGACY',
    ]);
    expect(meetingCaptureDecisionSourceEnum.enumValues).toContain('OCCURRENCE_OVERRIDE');
    expect(meetingCaptureOwnerModeEnum.enumValues).toEqual(['BOT', 'LOCAL_SYSTEM_AUDIO']);
    expect(meetingCaptureOwnershipStateEnum.enumValues).toEqual([
      'RESERVED',
      'CLAIMED',
      'ACTIVE',
      'RELEASING',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
    ]);
  });

  it('defines additive source-of-truth tables and nullable legacy links', () => {
    expect(
      [
        meetingCaptureClientSessions,
        meetingCapturePreferences,
        meetingCaptureModeControls,
        meetingCaptureOccurrences,
        meetingCaptureOccurrenceCalendarEvents,
        meetingCaptureOwnerships,
        meetingCaptureOwnershipEvents,
      ].map(getTableName),
    ).toEqual([
      'meeting_capture_client_sessions',
      'meeting_capture_preferences',
      'meeting_capture_mode_controls',
      'meeting_capture_occurrences',
      'meeting_capture_occurrence_calendar_events',
      'meeting_capture_ownerships',
      'meeting_capture_ownership_events',
    ]);

    expect(
      getTableConfig(meetings).columns.find((column) => column.name === 'capture_occurrence_id'),
    ).toMatchObject({ notNull: false });
    expect(
      getTableConfig(meetingCaptureSessions).columns.find(
        (column) => column.name === 'occurrence_id',
      ),
    ).toMatchObject({ notNull: false });
    expect(
      getTableConfig(meetingCaptureCommands).columns.find(
        (column) => column.name === 'expected_ownership_generation',
      ),
    ).toMatchObject({ notNull: false });
  });

  it('declares tenant fences, state checks, worker indexes and no raw target fields', () => {
    const occurrence = getTableConfig(meetingCaptureOccurrences);
    const ownership = getTableConfig(meetingCaptureOwnerships);
    const events = getTableConfig(meetingCaptureOwnershipEvents);
    const provenance = getTableConfig(meetingCaptureClientSessions);
    const browserInstallations = getTableConfig(browserCompanionInstallations);

    expect(occurrence.columns.map((column) => column.name)).not.toEqual(
      expect.arrayContaining(['meeting_url', 'passcode', 'password']),
    );
    expect(occurrence.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'capture_occurrences_org_key_uidx',
        'capture_occurrences_org_target_anchor_idx',
      ]),
    );
    expect(ownership.foreignKeys.map((fk) => fk.getName())).toEqual(
      expect.arrayContaining([
        'capture_ownerships_occurrence_tenant_target_fk',
        'capture_ownerships_bot_session_tenant_fk',
        'capture_ownerships_local_meeting_tenant_fk',
      ]),
    );
    expect(ownership.checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'capture_ownerships_mode_link_check',
        'capture_ownerships_surface_mode_check',
        'capture_ownerships_active_link_check',
        'capture_ownerships_lifecycle_lease_check',
        'capture_ownerships_state_timestamp_check',
        'capture_ownerships_timestamp_order_check',
      ]),
    );
    const surfaceModeCheck = ownership.checks.find(
      (check) => check.name === 'capture_ownerships_surface_mode_check',
    );
    expect(surfaceModeCheck).toBeDefined();
    expect(new PgDialect().sqlToQuery(surfaceModeCheck!.value).sql).toContain(
      "'BROWSER_EXTENSION'",
    );
    expect(ownership.indexes.map((index) => index.config.name)).toEqual(
      expect.arrayContaining([
        'capture_ownerships_org_live_target_uidx',
        'capture_ownerships_lease_recovery_idx',
      ]),
    );
    expect(events.checks.map((check) => check.name)).toContain(
      'capture_ownership_events_action_check',
    );
    expect(provenance.checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'capture_client_sessions_sid_hash_check',
        'capture_client_sessions_desktop_installation_check',
        'capture_client_sessions_surface_check',
        'capture_client_sessions_live_snapshot_check',
      ]),
    );
    expect(provenance.foreignKeys.map((fk) => fk.getName())).toContain(
      'capture_client_sessions_membership_tenant_fk',
    );
    expect(browserInstallations.indexes.map((index) => index.config.name)).toContain(
      'browser_companion_installations_current_user_uidx',
    );
    expect(browserInstallations.checks.map((check) => check.name)).toContain(
      'browser_companion_installations_paired_credential_check',
    );
    expect(
      getTableConfig(meetingCaptureOccurrenceCalendarEvents).uniqueConstraints.map(
        (constraint) => constraint.name,
      ),
    ).toContain('capture_occurrence_calendar_event_org_occ_unique');
    expect(getTableConfig(meetingCaptureCommands).checks.map((check) => check.name)).toContain(
      'capture_commands_ownership_fence_check',
    );
    expect(getTableConfig(meetingCaptureCommands).foreignKeys.map((fk) => fk.getName())).toContain(
      'capture_commands_session_occurrence_tenant_fk',
    );
  });
});

describe('capture occurrence identity', () => {
  it('converges query variants without retaining URL credentials', () => {
    const first = canonicalCaptureOccurrenceIdentity(
      'https://meet.google.com/ABC-DEFG-HIJ?authuser=1',
      now,
    );
    const second = canonicalCaptureOccurrenceIdentity(
      'https://meet.google.com/abc-defg-hij',
      new Date(now.getTime() + CAPTURE_OCCURRENCE_BUCKET_MS - 1),
    );
    expect(first.occurrenceKeySha256).toBe(second.occurrenceKeySha256);
    expect(first.canonicalTargetSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(first)).not.toContain('abc-defg-hij');

    const zoomA = canonicalCaptureOccurrenceIdentity(
      'https://acme.zoom.us/j/123456789?pwd=secret',
      now,
    );
    const zoomB = canonicalCaptureOccurrenceIdentity(
      'https://zoom.us/j/123456789?utm_source=test',
      now,
    );
    const zoomRegional = canonicalCaptureOccurrenceIdentity(
      'https://us06web.zoom.us/wc/123456789',
      now,
    );
    expect(zoomA.occurrenceKeySha256).toBe(zoomB.occurrenceKeySha256);
    expect(zoomB.occurrenceKeySha256).toBe(zoomRegional.occurrenceKeySha256);
    expect(JSON.stringify(zoomA)).not.toContain('secret');
  });

  it('separates recurring scheduled occurrences and rejects unsupported/spoofed URLs', () => {
    const first = canonicalCaptureOccurrenceIdentity('https://meet.google.com/abc-defg-hij', now);
    const later = canonicalCaptureOccurrenceIdentity(
      'https://meet.google.com/abc-defg-hij',
      new Date(now.getTime() + CAPTURE_OCCURRENCE_BUCKET_MS),
    );
    expect(first.occurrenceKeySha256).not.toBe(later.occurrenceKeySha256);
    expect(() => canonicalCaptureOccurrenceIdentity('https://evil.test/abc-defg-hij', now)).toThrow(
      'Google Meet and Zoom',
    );
    expect(() =>
      canonicalCaptureOccurrenceIdentity('https://meet.google.com.evil.test/abc-defg-hij', now),
    ).toThrow('Google Meet and Zoom');
    expect(() =>
      canonicalCaptureOccurrenceIdentity('https://meet.google.com/abc-defg-hij#secret', now),
    ).toThrow('invalid');
  });
});

describe('capture preference and rollout contracts', () => {
  it('defaults web to BOT and desktop/legacy to LOCAL without selecting desktop bots', () => {
    expect(DEFAULT_CAPTURE_PREFERENCE).toEqual({
      webMode: 'BOT',
      desktopMode: 'LOCAL_SYSTEM_AUDIO',
      version: 1,
    });
    expect(
      resolvePreferredCaptureMode({ surface: 'WEB', cohortKey: 'org-1:user-1' }),
    ).toMatchObject({ mode: 'BOT', decisionSource: 'SURFACE_DEFAULT', enforced: false });
    expect(
      resolvePreferredCaptureMode({ surface: 'BROWSER_EXTENSION', cohortKey: 'org-1:user-1' }),
    ).toMatchObject({ mode: 'BOT', decisionSource: 'SURFACE_DEFAULT', enforced: false });
    expect(
      resolvePreferredCaptureMode({ surface: 'DESKTOP', cohortKey: 'org-1:user-1' }),
    ).toMatchObject({ mode: 'LOCAL_SYSTEM_AUDIO', enforced: false });
    expect(
      resolvePreferredCaptureMode({
        surface: 'LEGACY',
        preference: { webMode: 'BOT', desktopMode: 'BOT' },
        cohortKey: 'org-1:user-1',
      }),
    ).toMatchObject({ mode: 'LOCAL_SYSTEM_AUDIO', decisionSource: 'LEGACY' });
  });

  it('applies org allow, force and rollout controls fail closed', () => {
    expect(
      resolvePreferredCaptureMode({
        surface: 'WEB',
        controls: { ...DEFAULT_CAPTURE_MODE_CONTROLS, allowWebBot: false },
        cohortKey: 'org-1:user-1',
      }),
    ).toMatchObject({ mode: 'DISABLED' });
    expect(
      resolvePreferredCaptureMode({
        surface: 'DESKTOP',
        preference: { webMode: 'BOT', desktopMode: 'BOT' },
        controls: {
          ...DEFAULT_CAPTURE_MODE_CONTROLS,
          allowDesktopBot: true,
          desktopBotRolloutPercent: 100,
        },
        cohortKey: 'org-1:user-1',
      }),
    ).toMatchObject({ mode: 'BOT', decisionSource: 'USER_PREFERENCE' });
    expect(
      resolvePreferredCaptureMode({
        surface: 'DESKTOP',
        preference: { webMode: 'BOT', desktopMode: 'BOT' },
        controls: {
          ...DEFAULT_CAPTURE_MODE_CONTROLS,
          allowDesktopBot: true,
          desktopBotRolloutPercent: 0,
        },
        cohortKey: 'org-1:user-1',
      }),
    ).toMatchObject({ mode: 'LOCAL_SYSTEM_AUDIO' });
    expect(
      resolvePreferredCaptureMode({
        surface: 'DESKTOP',
        preference: { webMode: 'BOT', desktopMode: 'LOCAL_SYSTEM_AUDIO' },
        controls: {
          ...DEFAULT_CAPTURE_MODE_CONTROLS,
          allowDesktopBot: true,
          forcedDesktopMode: 'BOT',
          desktopBotRolloutPercent: 0,
          ownershipEnforcementPercent: 100,
        },
        cohortKey: 'org-1:user-1',
      }),
    ).toEqual({ mode: 'BOT', decisionSource: 'ORGANIZATION_POLICY', enforced: true });
    expect(() =>
      resolvePreferredCaptureMode({
        surface: 'SPOOFED' as 'WEB',
        cohortKey: 'org-1:user-1',
      }),
    ).toThrow('surface is invalid');
  });

  it('uses version CAS for preferences', () => {
    const current = {
      id: 'preference-1',
      organizationId: 'org-1',
      userId: 'user-1',
      membershipId: 'member-1',
      webMode: 'BOT' as const,
      desktopMode: 'LOCAL_SYSTEM_AUDIO' as const,
      version: 1,
    };
    expect(
      nextCapturePreferenceVersion(current, current, {
        webMode: 'BOT',
        desktopMode: 'BOT',
      }),
    ).toMatchObject({ desktopMode: 'BOT', version: 2 });
    expect(() =>
      nextCapturePreferenceVersion(
        current,
        { ...current, version: 0 },
        {
          webMode: 'BOT',
          desktopMode: 'BOT',
        },
      ),
    ).toThrow('CAS is stale');
    expect(
      defaultCapturePreferenceForMembership('preference-2', {
        membershipId: 'member-2',
        organizationId: 'org-1',
        userId: 'user-2',
      }),
    ).toMatchObject({
      membershipId: 'member-2',
      organizationId: 'org-1',
      userId: 'user-2',
      webMode: 'BOT',
      desktopMode: 'LOCAL_SYSTEM_AUDIO',
    });
  });
});

describe('capture ownership fencing contracts', () => {
  it.each([
    ['PLAN', 'MANUAL', 'occurrence-1', 0],
    ['PLAN', 'CALENDAR', 'occurrence-1', 1],
    ['CANCEL', 'SESSION', 'occurrence-1', 1],
    ['RETRY', 'SESSION', 'occurrence-1', 2],
    ['REJOIN', 'SESSION', 'occurrence-1', 2],
    ['DELETE_VENDOR_MEDIA', 'SESSION', 'occurrence-1', 2],
    ['RECONCILE', 'CALENDAR', 'occurrence-1', 3],
    ['RECONCILE', 'SESSION', 'occurrence-1', 3],
  ] as const)('accepts fenced %s/%s commands', (type, targetKind, occurrenceId, generation) => {
    expect(() =>
      assertCaptureCommandOwnershipFence({
        type,
        targetKind,
        occurrenceId,
        expectedOwnershipGeneration: generation,
      }),
    ).not.toThrow();
  });

  it('keeps legacy command fences paired-null and rejects partial/global/stale-zero fences', () => {
    expect(() =>
      assertCaptureCommandOwnershipFence({
        type: 'PLAN',
        targetKind: 'MANUAL',
        occurrenceId: null,
        expectedOwnershipGeneration: null,
      }),
    ).not.toThrow();
    for (const input of [
      {
        type: 'PLAN' as const,
        targetKind: 'MANUAL' as const,
        occurrenceId: 'occurrence-1',
        expectedOwnershipGeneration: null,
      },
      {
        type: 'CANCEL' as const,
        targetKind: 'SESSION' as const,
        occurrenceId: 'occurrence-1',
        expectedOwnershipGeneration: 0,
      },
      {
        type: 'RECONCILE' as const,
        targetKind: 'GLOBAL' as const,
        occurrenceId: 'occurrence-1',
        expectedOwnershipGeneration: 1,
      },
    ]) {
      expect(() => assertCaptureCommandOwnershipFence(input)).toThrow('invalid');
    }
  });

  it('uses 15s/45s/90s timing and fences wrong surfaces, tokens and generations', () => {
    expect([CAPTURE_HEARTBEAT_INTERVAL_MS, CAPTURE_OWNERSHIP_LEASE_MS]).toEqual([15_000, 45_000]);
    expect(CAPTURE_OWNERSHIP_RECOVERY_GRACE_MS).toBe(90_000);
    expect(() =>
      claimCaptureOwnership(null, {
        expectedGeneration: 0,
        ownerMode: 'LOCAL_SYSTEM_AUDIO',
        ownerSurface: 'WEB',
        leaseToken: token,
        now,
      }),
    ).toThrow('not allowed');

    const claimed = claimCaptureOwnership(null, {
      expectedGeneration: 0,
      ownerMode: 'LOCAL_SYSTEM_AUDIO',
      ownerSurface: 'DESKTOP',
      leaseToken: token,
      now,
    });
    expect(claimed).toMatchObject({ state: 'CLAIMED', generation: 1 });
    expect(claimed.claimedAt).toEqual(now);
    expect(claimed.leaseTokenSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(() =>
      heartbeatCaptureOwnership(claimed, {
        expectedGeneration: 2,
        leaseToken: token,
        now: new Date(now.getTime() + 1),
      }),
    ).toThrow('stale');
    const heartbeated = heartbeatCaptureOwnership(claimed, {
      expectedGeneration: 1,
      leaseToken: token,
      now: new Date(now.getTime() + 15_000),
    });
    expect(() =>
      heartbeatCaptureOwnership(heartbeated, {
        expectedGeneration: 1,
        leaseToken: token,
        now: new Date(now.getTime() + 14_999),
      }),
    ).toThrow('stale');
    const active = activateCaptureOwnership(heartbeated, {
      expectedGeneration: 1,
      leaseToken: token,
      now: new Date(now.getTime() + 15_001),
      localMeetingId: 'meeting-local-1',
    });
    expect(active).toMatchObject({ state: 'ACTIVE' });
    expect(active.activatedAt).toEqual(new Date(now.getTime() + 15_001));
    expect(() =>
      heartbeatCaptureOwnership(claimed, {
        expectedGeneration: 1,
        leaseToken: 'different-ownership-token-that-is-long-enough',
        now: new Date(now.getTime() + 1),
      }),
    ).toThrow('stale');
  });

  it('recovers a lost-token owner atomically at the exact grace boundary', async () => {
    const claimed = claimCaptureOwnership(null, {
      expectedGeneration: 0,
      ownerMode: 'BOT',
      ownerSurface: 'WEB',
      leaseToken: token,
      now,
    });
    const activeBot = activateCaptureOwnership(claimed, {
      expectedGeneration: 1,
      leaseToken: token,
      now: new Date(now.getTime() + 1),
      botSessionId: 'bot-session-old',
    });
    expect(() =>
      heartbeatCaptureOwnership(activeBot, {
        expectedGeneration: 1,
        leaseToken: token,
        now: activeBot.leaseExpiresAt!,
      }),
    ).toThrow('stale');
    const oneMsBeforeRecovery = new Date(
      activeBot.leaseExpiresAt!.getTime() + CAPTURE_OWNERSHIP_RECOVERY_GRACE_MS - 1,
    );
    const identified = {
      ...activeBot,
      ownershipId: 'ownership-1',
      organizationId: 'org-1',
      occurrenceId: 'occurrence-1',
    };
    expect(() =>
      recoverCaptureOwnership(identified, {
        ownershipId: 'ownership-1',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-1',
        observedGeneration: 1,
        ownerMode: 'BOT',
        ownerSurface: 'WEB',
        replacementLeaseToken: `${token}-replacement`,
        now: oneMsBeforeRecovery,
      }),
    ).toThrow('grace is active');
    expect(() =>
      recoverCaptureOwnership(identified, {
        ownershipId: 'ownership-1',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-1',
        observedGeneration: 0,
        ownerMode: 'BOT',
        ownerSurface: 'WEB',
        replacementLeaseToken: `${token}-replacement`,
        now: new Date(oneMsBeforeRecovery.getTime() + 1),
      }),
    ).toThrow('observation is stale');

    let persistedGeneration = 1;
    const compareAndSwap = jest.fn(async (observed: { generation: number }) => {
      if (persistedGeneration !== observed.generation) return false;
      persistedGeneration = observed.generation + 1;
      return true;
    });
    const proposal = {
      ownershipId: 'ownership-1',
      organizationId: 'org-1',
      occurrenceId: 'occurrence-1',
      observedGeneration: 1,
      ownerMode: 'BOT',
      ownerSurface: 'WEB',
      replacementLeaseToken: `${token}-replacement`,
      now: new Date(oneMsBeforeRecovery.getTime() + 1),
    } as const;
    const results = await Promise.allSettled([
      recoverCaptureOwnershipAtomically({ current: identified, proposal, compareAndSwap }),
      recoverCaptureOwnershipAtomically({ current: identified, proposal, compareAndSwap }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const recovered = results.find((result) => result.status === 'fulfilled');
    expect(recovered).toMatchObject({
      value: {
        generation: 2,
        ownerMode: 'BOT',
        state: 'CLAIMED',
        botSessionId: null,
        localMeetingId: null,
      },
    });
    expect(() =>
      heartbeatCaptureOwnership((recovered as PromiseFulfilledResult<typeof identified>).value, {
        expectedGeneration: 1,
        leaseToken: token,
        now: proposal.now,
      }),
    ).toThrow('stale');
  });

  it('enforces the state matrix and clears secrets on terminal release', () => {
    const claimed = claimCaptureOwnership(null, {
      expectedGeneration: 0,
      ownerMode: 'BOT',
      ownerSurface: 'WEB',
      leaseToken: token,
      now,
    });
    expect(() => assertCaptureOwnershipTransition('CLAIMED', 'COMPLETED')).toThrow('invalid');
    const cancelled = releaseCaptureOwnership(claimed, {
      expectedGeneration: 1,
      leaseToken: token,
      terminalState: 'CANCELLED',
      now: new Date(now.getTime() + 1),
    });
    expect(cancelled).toMatchObject({
      state: 'CANCELLED',
      leaseTokenSha256: null,
      leaseExpiresAt: null,
    });
  });

  it('clears stale local links and rejects automatic cross-mode recovery', () => {
    const localToken = `${token}-local`;
    const claimedLocal = claimCaptureOwnership(null, {
      expectedGeneration: 0,
      ownerMode: 'LOCAL_SYSTEM_AUDIO',
      ownerSurface: 'DESKTOP',
      leaseToken: localToken,
      now,
    });
    const activeLocal = activateCaptureOwnership(claimedLocal, {
      expectedGeneration: 1,
      leaseToken: localToken,
      now: new Date(now.getTime() + 1),
      localMeetingId: 'local-meeting-old',
    });
    const identifiedLocal = {
      ...activeLocal,
      ownershipId: 'ownership-local',
      organizationId: 'org-1',
      occurrenceId: 'occurrence-local',
    };
    const recoveryNow = new Date(
      activeLocal.leaseExpiresAt!.getTime() + CAPTURE_OWNERSHIP_RECOVERY_GRACE_MS,
    );
    const recoveredLocal = recoverCaptureOwnership(identifiedLocal, {
      ownershipId: 'ownership-local',
      organizationId: 'org-1',
      occurrenceId: 'occurrence-local',
      observedGeneration: 1,
      ownerMode: 'LOCAL_SYSTEM_AUDIO',
      ownerSurface: 'DESKTOP',
      replacementLeaseToken: `${token}-local-replacement`,
      now: recoveryNow,
    });
    expect(recoveredLocal).toMatchObject({
      state: 'CLAIMED',
      generation: 2,
      botSessionId: null,
      localMeetingId: null,
    });
    expect(() =>
      recoverCaptureOwnership(identifiedLocal, {
        ownershipId: 'ownership-local',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-local',
        observedGeneration: 1,
        ownerMode: 'BOT',
        ownerSurface: 'WEB',
        replacementLeaseToken: `${token}-cross-mode`,
        now: recoveryNow,
      }),
    ).toThrow('cross-mode handoff');

    const claimedBot = claimCaptureOwnership(null, {
      expectedGeneration: 0,
      ownerMode: 'BOT',
      ownerSurface: 'WEB',
      leaseToken: token,
      now,
    });
    const identifiedBot = {
      ...claimedBot,
      ownershipId: 'ownership-bot',
      organizationId: 'org-1',
      occurrenceId: 'occurrence-bot',
    };
    const botRecoveryNow = new Date(
      claimedBot.leaseExpiresAt!.getTime() + CAPTURE_OWNERSHIP_RECOVERY_GRACE_MS,
    );
    expect(() =>
      recoverCaptureOwnership(identifiedBot, {
        ownershipId: 'ownership-bot',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-bot',
        observedGeneration: 1,
        ownerMode: 'BOT',
        ownerSurface: 'AUTOMATION',
        replacementLeaseToken: `${token}-surface-change`,
        now: botRecoveryNow,
      }),
    ).toThrow('not rollout-authorized');
    expect(
      recoverCaptureOwnership(identifiedBot, {
        ownershipId: 'ownership-bot',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-bot',
        observedGeneration: 1,
        ownerMode: 'BOT',
        ownerSurface: 'AUTOMATION',
        allowSurfaceChange: true,
        replacementLeaseToken: `${token}-surface-change-allowed`,
        now: botRecoveryNow,
      }),
    ).toMatchObject({ ownerSurface: 'AUTOMATION', ownerMode: 'BOT' });
    expect(() =>
      recoverCaptureOwnership(identifiedBot, {
        ownershipId: 'ownership-bot',
        organizationId: 'org-1',
        occurrenceId: 'occurrence-bot',
        observedGeneration: 1,
        ownerMode: 'LOCAL_SYSTEM_AUDIO',
        ownerSurface: 'DESKTOP',
        replacementLeaseToken: `${token}-cross-mode-two`,
        now: botRecoveryNow,
      }),
    ).toThrow('cross-mode handoff');
  });

  it('allowlists audit reasons and hashes verified session provenance', () => {
    expect(() => assertCaptureOwnershipAuditReason('OWNER_CONFLICT')).not.toThrow();
    expect(() => assertCaptureOwnershipAuditReason('raw provider body')).toThrow('allowlisted');
    expect(hashCaptureClientSessionSid('verified-workos-session-sid')).toMatch(/^[0-9a-f]{64}$/);
    expect(() => hashCaptureClientSessionSid(' short ')).toThrow('invalid');
    expect(hashCaptureInstallationId('desktop_installation_123')).toMatch(/^[0-9a-f]{64}$/);
    expect(() => hashCaptureInstallationId('not canonical!')).toThrow('canonical');
  });

  it('creates, resolves, rotates and irrevocably revokes trusted session provenance', () => {
    const membership = {
      membershipId: 'member-1',
      organizationId: 'org-1',
      userId: 'user-1',
    };
    const provenance = createCaptureClientSessionProvenance({
      verifiedSid: 'verified-workos-session-sid',
      surface: 'DESKTOP',
      installationIdSha256: hashCaptureInstallationId('desktop_installation_123'),
      membership,
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
      now,
    });
    expect(() =>
      createCaptureClientSessionProvenance({
        verifiedSid: 'verified-workos-session-future',
        surface: 'WEB',
        membership,
        issuedAt: new Date(now.getTime() + 1),
        expiresAt: new Date(now.getTime() + 3_600_000),
        now,
      }),
    ).toThrow('invalid');
    expect(
      resolveCaptureClientSessionProvenance(provenance, {
        verifiedSid: 'verified-workos-session-sid',
        membership,
        now: new Date(now.getTime() + 1),
      }),
    ).toMatchObject({ surface: 'DESKTOP', version: 1 });
    expect(() =>
      resolveCaptureClientSessionProvenance(provenance, {
        verifiedSid: 'verified-workos-session-sid',
        membership: { ...membership, organizationId: 'org-other' },
        now: new Date(now.getTime() + 1),
      }),
    ).toThrow('not authoritative');
    expect(() =>
      resolveCaptureClientSessionProvenance(provenance, {
        verifiedSid: 'verified-workos-session-sid',
        membership,
        now: new Date(now.getTime() - 1),
      }),
    ).toThrow('not authoritative');
    const rotated = rotateCaptureClientSessionProvenance(provenance, {
      expectedVersion: 1,
      currentVerifiedSid: 'verified-workos-session-sid',
      nextVerifiedSid: 'verified-workos-session-sid-next',
      nextExpiresAt: new Date(now.getTime() + 7_200_000),
      now: new Date(now.getTime() + 2),
    });
    expect(rotated).toMatchObject({ version: 2, surface: 'DESKTOP' });
    const revoked = revokeCaptureClientSessionProvenance(rotated, {
      expectedVersion: 2,
      verifiedSid: 'verified-workos-session-sid-next',
      now: new Date(now.getTime() + 3),
    });
    expect(revoked).toMatchObject({ version: 3, revokedAt: new Date(now.getTime() + 3) });
    expect(
      revokeCaptureClientSessionProvenance(revoked, {
        expectedVersion: 3,
        verifiedSid: 'verified-workos-session-sid-next',
        now: new Date(now.getTime() + 4),
      }),
    ).toBe(revoked);
    expect(() =>
      rotateCaptureClientSessionProvenance(revoked, {
        expectedVersion: 3,
        currentVerifiedSid: 'verified-workos-session-sid-next',
        nextVerifiedSid: 'verified-workos-session-sid-third',
        nextExpiresAt: new Date(now.getTime() + 9_000_000),
        now: new Date(now.getTime() + 4),
      }),
    ).toThrow('cannot be rotated');
  });
});
