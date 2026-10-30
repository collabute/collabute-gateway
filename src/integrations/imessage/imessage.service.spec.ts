import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { getPermissionsForRole } from '@/identity/permissions/permissions.constants';
import type { ImessagePhotonBridge, PhotonMessage } from './imessage-photon.bridge';
import { extractImessageSetupCode, ImessageService } from './imessage.service';
import { DEFAULT_IMESSAGE_SETTINGS, type ImessageDirectMessageReason } from './imessage.types';

function createMessage(text: string, id = 'msg_1'): PhotonMessage {
  return {
    content: { text, type: 'text' },
    direction: 'inbound',
    id,
    sender: { id: '+15551234567' },
  };
}

function createConfig(values: Record<string, string | undefined>) {
  return { get: jest.fn((key: string) => values[key]) };
}

/** A drizzle `select().from().where().limit()` chain resolving to each queued result in turn. */
function selectChain(...results: unknown[][]) {
  const limit = jest.fn();
  for (const result of results) limit.mockResolvedValueOnce(result);
  const where = jest.fn(() => ({ limit }));
  const innerJoin = jest.fn();
  const from = jest.fn(() => ({ where, innerJoin }));
  innerJoin.mockImplementation(() => ({ innerJoin, where }));
  return { select: jest.fn(() => ({ from })), limit, where };
}

function connectionRow(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    id: 'conn_1',
    lastInboundAt: null,
    lastOutboundAt: null,
    optedInAt: new Date('2026-10-01T10:00:00.000Z'),
    organizationId: 'org_1',
    phoneLast4: '4567',
    photonSpaceId: 'space_1',
    status: 'connected',
    userId: 'user_1',
    verificationExpiresAt: null,
    ...overrides,
  };
}

function settingsRow(overrides: Record<string, unknown> = {}) {
  return {
    followUpsEnabled: true,
    meetingPrepEnabled: true,
    postMeetingAnnouncementsEnabled: true,
    quietHoursEnabled: false,
    quietHoursEnd: '08:00',
    quietHoursStart: '18:00',
    timezone: 'UTC',
    tone: 'funny',
    ...overrides,
  };
}

describe('extractImessageSetupCode', () => {
  it('extracts formatted setup codes', () => {
    expect(extractImessageSetupCode('IMSG-ABC-234')).toBe('ABC234');
  });

  it('extracts formatted setup codes without requiring digits', () => {
    expect(extractImessageSetupCode('IMSG-ABC-DEF')).toBe('ABCDEF');
  });

  it('extracts standalone setup codes', () => {
    expect(extractImessageSetupCode('ABC234')).toBe('ABC234');
  });

  it('ignores non-code text', () => {
    expect(extractImessageSetupCode('help me with my meetings')).toBeNull();
  });

  it('does not treat normal six-letter replies as setup codes', () => {
    expect(extractImessageSetupCode('Please')).toBeNull();
  });
});

describe('ImessageService security and relinking', () => {
  const secret = 'test-internal-service-key-32-bytes';
  const configService = createConfig({
    INTERNAL_SERVICE_KEY: secret,
    PHOTON_IMESSAGE_PHONE_NUMBER: '+14155550100',
  });

  it('rejects setup codes sent from a group conversation before querying the database', async () => {
    const drizzle = { db: { select: jest.fn() } };
    const service = new ImessageService(
      drizzle as never,
      configService as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await expect(
      service.consumeSetupCodeFromText(
        { id: 'group_1', send: jest.fn(), type: 'group' },
        createMessage('IMSG-ABC-234'),
        'IMSG-ABC-234',
      ),
    ).resolves.toEqual({ kind: 'unsupported_conversation' });
    expect(drizzle.db.select).not.toHaveBeenCalled();
  });

  it('matches a connected space only to its persisted sender hash', async () => {
    const phoneNumberHash = createHmac('sha256', secret).update('+15551234567').digest('hex');
    const limit = jest.fn().mockResolvedValue([{ phoneNumberHash }]);
    const drizzle = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit })) })),
        })),
      },
    };
    const service = new ImessageService(drizzle as never, configService as never, {} as never);

    await expect(service.isSenderAuthorizedForSpace('space_1', '+1 (555) 123-4567')).resolves.toBe(
      true,
    );
    await expect(service.isSenderAuthorizedForSpace('space_1', '+1 555 999 0000')).resolves.toBe(
      false,
    );
  });

  it('falls back to the comms dev secret for sender hashes when INTERNAL_SERVICE_KEY is unset', async () => {
    const phoneNumberHash = createHmac('sha256', 'collabute-imessage-dev-secret')
      .update('+15551234567')
      .digest('hex');
    const limit = jest.fn().mockResolvedValue([{ phoneNumberHash }]);
    const drizzle = {
      db: {
        select: jest.fn(() => ({
          from: jest.fn(() => ({ where: jest.fn(() => ({ limit })) })),
        })),
      },
    };
    const service = new ImessageService(drizzle as never, createConfig({}) as never, {} as never);

    await expect(service.isSenderAuthorizedForSpace('space_1', '+15551234567')).resolves.toBe(true);
  });

  it('resets disabled bindings to pending without replacing an active binding', async () => {
    const settingsOnConflict = jest.fn().mockResolvedValue(undefined);
    const connectionOnConflict = jest.fn().mockResolvedValue(undefined);
    const insert = jest
      .fn()
      .mockReturnValueOnce({
        values: jest.fn(() => ({ onConflictDoNothing: settingsOnConflict })),
      })
      .mockReturnValueOnce({
        values: jest.fn(() => ({ onConflictDoUpdate: connectionOnConflict })),
      });
    const service = new ImessageService(
      { db: { insert } } as never,
      configService as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await service.createSetupCode({ organizationId: 'org_1', userId: 'user_1' });

    expect(connectionOnConflict).toHaveBeenCalledWith({
      target: expect.any(Array),
      set: {
        status: expect.anything(),
        verificationCodeHash: expect.any(String),
        verificationExpiresAt: expect.any(Date),
      },
    });
  });

  it('stores the setup code as the same HMAC-SHA256 hash the communication service wrote', async () => {
    const connectionValues = jest.fn(() => ({
      onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
    }));
    const insert = jest
      .fn()
      .mockReturnValueOnce({
        values: jest.fn(() => ({ onConflictDoNothing: jest.fn().mockResolvedValue(undefined) })),
      })
      .mockReturnValueOnce({ values: connectionValues });
    const service = new ImessageService(
      { db: { insert } } as never,
      configService as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    const result = await service.createSetupCode({ organizationId: 'org_1', userId: 'user_1' });

    const rawCode = result.code.replace(/^IMSG-/, '').replace('-', '');
    const stored = (
      connectionValues.mock.calls[0] as unknown as [{ verificationCodeHash: string }]
    )[0];
    expect(stored.verificationCodeHash).toBe(
      createHmac('sha256', secret).update(rawCode).digest('hex'),
    );
    expect(result).toEqual({
      code: expect.stringMatching(/^IMSG-[A-Z2-9]{3}-[A-Z2-9]{3}$/),
      configured: true,
      expiresAt: expect.any(String),
      expiresInSeconds: 600,
      instructions: `Text ${result.code} to +14155550100 to finish setup.`,
      setupPhoneNumber: '+14155550100',
      setupUrl: `sms:+14155550100?&body=${encodeURIComponent(result.code)}`,
      success: true,
    });
  });

  it('resolves a connected space with the gateway role permissions', async () => {
    const chain = selectChain(
      [
        {
          connectionId: 'conn_1',
          email: 'user@example.com',
          enabled: true,
          organizationId: 'org_1',
          platformUserId: 'user_1',
          status: 'connected',
          userRole: 'member',
        },
      ],
      [],
    );
    const service = new ImessageService(
      { db: { select: chain.select } } as never,
      configService as never,
      {} as never,
    );

    await expect(service.resolvePrincipalForSpace('space_1')).resolves.toEqual({
      connectionId: 'conn_1',
      email: 'user@example.com',
      isEnabled: true,
      organizationId: 'org_1',
      platformUserId: 'user_1',
      settings: DEFAULT_IMESSAGE_SETTINGS,
      userPermissions: [...getPermissionsForRole('member')],
      userRole: 'member',
    });
  });
});

describe('ImessageService without Photon credentials', () => {
  const bridge = { isConfigured: jest.fn(() => false) } as unknown as ImessagePhotonBridge;

  it('reports configured: false in the status', async () => {
    const chain = selectChain([], []);
    const service = new ImessageService(
      { db: { select: chain.select } } as never,
      createConfig({}) as never,
      bridge,
    );

    await expect(
      service.getStatusForUser({ organizationId: 'org_1', userId: 'user_1' }),
    ).resolves.toEqual({
      appleIdEmail: null,
      configured: false,
      connected: false,
      connectionId: null,
      deviceName: null,
      enabled: false,
      error: null,
      lastSeenAt: null,
      phoneNumber: null,
      photonSpaceId: null,
      setupCodeExpiresAt: null,
      settings: DEFAULT_IMESSAGE_SETTINGS,
      status: 'disabled',
      verifiedAt: null,
    });
  });

  it('rejects setup-code requests with a 400', async () => {
    const insert = jest.fn();
    const service = new ImessageService(
      { db: { insert } } as never,
      createConfig({ PHOTON_IMESSAGE_PHONE_NUMBER: '+14155550100' }) as never,
      bridge,
    );

    await expect(
      service.createSetupCode({ organizationId: 'org_1', userId: 'user_1' }),
    ).rejects.toThrow(new BadRequestException('iMessage integration is not configured'));
    expect(insert).not.toHaveBeenCalled();
  });

  it('returns integration_not_configured for direct messages', async () => {
    const chain = selectChain([connectionRow()], [settingsRow()]);
    const service = new ImessageService(
      { db: { select: chain.select } } as never,
      createConfig({}) as never,
      bridge,
    );

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', 'Prep notes', 'meeting_prep'),
    ).resolves.toEqual({ delivered: false, reason: 'integration_not_configured' });
  });

  it('reports the organization summary as not configured', async () => {
    const where = jest.fn().mockResolvedValue([
      { enabled: true, status: 'connected' },
      { enabled: false, status: 'disabled' },
    ]);
    const service = new ImessageService(
      { db: { select: jest.fn(() => ({ from: jest.fn(() => ({ where })) })) } } as never,
      createConfig({}) as never,
      bridge,
    );

    await expect(service.getInternalStatus('org_1')).resolves.toEqual({
      configured: false,
      connected: true,
      disabledConnections: 1,
      enabledConnections: 1,
      totalConnections: 2,
    });
  });
});

describe('ImessageService.getStatusForUser', () => {
  it('maps a connected row to the status shape', async () => {
    const lastInboundAt = new Date('2026-10-02T09:00:00.000Z');
    const lastOutboundAt = new Date('2026-10-03T09:00:00.000Z');
    const chain = selectChain(
      [connectionRow({ lastInboundAt, lastOutboundAt })],
      [settingsRow({ tone: 'concise', timezone: 'Europe/London' })],
    );
    const service = new ImessageService(
      { db: { select: chain.select } } as never,
      createConfig({}) as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await expect(
      service.getStatusForUser({ organizationId: 'org_1', userId: 'user_1' }),
    ).resolves.toEqual({
      appleIdEmail: null,
      configured: true,
      connected: true,
      connectionId: 'conn_1',
      deviceName: null,
      enabled: true,
      error: null,
      lastSeenAt: lastOutboundAt.toISOString(),
      phoneNumber: '***4567',
      photonSpaceId: 'space_1',
      setupCodeExpiresAt: null,
      settings: {
        ...DEFAULT_IMESSAGE_SETTINGS,
        timezone: 'Europe/London',
        tone: 'concise',
      },
      status: 'active',
      verifiedAt: '2026-10-01T10:00:00.000Z',
    });
  });

  it('returns the empty status without touching the database when the user has no organization', async () => {
    const select = jest.fn();
    const service = new ImessageService(
      { db: { select } } as never,
      createConfig({}) as never,
      { isConfigured: jest.fn(() => true) } as never,
    );

    await expect(
      service.getStatusForUser({ organizationId: null, userId: 'user_1' }),
    ).resolves.toMatchObject({ configured: true, connected: false, status: 'disabled' });
    expect(select).not.toHaveBeenCalled();
  });
});

describe('ImessageService.sendDirectMessageToUser', () => {
  function createSendService(
    connection: Record<string, unknown> | null,
    settings: Record<string, unknown> = {},
  ) {
    const chain = selectChain(connection ? [connection] : [], [settingsRow(settings)]);
    const updateWhere = jest.fn().mockResolvedValue(undefined);
    const update = jest.fn(() => ({ set: jest.fn(() => ({ where: updateWhere })) }));
    const insertValues = jest.fn().mockResolvedValue(undefined);
    const insert = jest.fn(() => ({ values: insertValues }));
    const space = { id: 'space_1', send: jest.fn() };
    const bridge = {
      getSpace: jest.fn().mockResolvedValue(space),
      isConfigured: jest.fn(() => true),
      sendText: jest.fn().mockResolvedValue({ id: 'out_1' }),
    };
    const service = new ImessageService(
      { db: { insert, select: chain.select, update } } as never,
      createConfig({}) as never,
      bridge as never,
    );
    return { bridge, insertValues, service, space };
  }

  // Quiet hours covering the whole day: start === end counts as always quiet.
  const alwaysQuiet = { quietHoursEnabled: true, quietHoursEnd: '00:00', quietHoursStart: '00:00' };

  it('sends and records the outbound message', async () => {
    const { bridge, insertValues, service, space } = createSendService(connectionRow());

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', '  Prep notes  ', 'meeting_prep'),
    ).resolves.toEqual({ delivered: true, messageId: 'out_1' });

    expect(bridge.getSpace).toHaveBeenCalledWith('space_1');
    expect(bridge.sendText).toHaveBeenCalledWith(space, 'Prep notes');
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyPreview: 'Prep notes',
        direction: 'outbound',
        photonMessageId: 'out_1',
        status: 'sent',
      }),
    );
  });

  it('returns send_failed and records the failure when Photon throws', async () => {
    const { bridge, insertValues, service } = createSendService(connectionRow());
    bridge.sendText.mockRejectedValue(new Error('boom'));

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', 'Prep notes', 'manual'),
    ).resolves.toEqual({ delivered: false, error: 'boom', reason: 'send_failed' });
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it('rejects text over 4000 characters', async () => {
    const { service } = createSendService(connectionRow());

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', 'a'.repeat(4001)),
    ).rejects.toThrow(new BadRequestException('text must be 4000 characters or less'));
  });

  it.each([
    ['meeting_prep', { meetingPrepEnabled: false }],
    ['follow_up', { followUpsEnabled: false }],
    ['after_meeting_announcement', { postMeetingAnnouncementsEnabled: false }],
  ] as const)('honours the %s toggle', async (reason, settings) => {
    const { bridge, service } = createSendService(connectionRow(), settings);

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', 'Hello', reason),
    ).resolves.toEqual({ delivered: false, reason: 'disabled_by_settings' });
    expect(bridge.sendText).not.toHaveBeenCalled();
  });

  it('treats an unknown reason as disabled by settings', async () => {
    const { bridge, service } = createSendService(connectionRow());

    await expect(
      service.sendDirectMessageToUser(
        'org_1',
        'user_1',
        'Hello',
        'unknown_reason' as ImessageDirectMessageReason,
      ),
    ).resolves.toEqual({ delivered: false, reason: 'disabled_by_settings' });
    expect(bridge.sendText).not.toHaveBeenCalled();
  });

  it('holds non-schedule messages during quiet hours', async () => {
    const { bridge, service } = createSendService(connectionRow(), alwaysQuiet);

    await expect(
      service.sendDirectMessageToUser('org_1', 'user_1', 'Hello', 'meeting_prep'),
    ).resolves.toEqual({ delivered: false, reason: 'quiet_hours' });
    expect(bridge.sendText).not.toHaveBeenCalled();
  });

  describe.each(['schedule_run', 'schedule_run_failed'] as const)('reason %s', (reason) => {
    it('is delivered even with every notification toggle off', async () => {
      const { bridge, service } = createSendService(connectionRow(), {
        followUpsEnabled: false,
        meetingPrepEnabled: false,
        postMeetingAnnouncementsEnabled: false,
      });

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: true, messageId: 'out_1' });
      expect(bridge.sendText).toHaveBeenCalled();
    });

    it('skips quiet hours', async () => {
      const { bridge, service } = createSendService(connectionRow(), alwaysQuiet);

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: true, messageId: 'out_1' });
      expect(bridge.sendText).toHaveBeenCalled();
    });

    it('is not sent when the user has no connection', async () => {
      const { bridge, service } = createSendService(null);

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: false, reason: 'no_identity' });
      expect(bridge.sendText).not.toHaveBeenCalled();
    });

    it('is not sent while setup is still pending', async () => {
      const { bridge, service } = createSendService(
        connectionRow({ enabled: false, photonSpaceId: null, status: 'pending' }),
      );

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: false, reason: 'no_identity' });
      expect(bridge.sendText).not.toHaveBeenCalled();
    });

    it('is not sent after the user texted STOP or disabled iMessage', async () => {
      const { bridge, service } = createSendService(
        connectionRow({ enabled: false, status: 'disabled' }),
      );

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: false, reason: 'no_identity' });
      expect(bridge.sendText).not.toHaveBeenCalled();
    });

    it('is not sent when the connection is switched off', async () => {
      const { bridge, service } = createSendService(connectionRow({ enabled: false }));

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: false, reason: 'disabled' });
      expect(bridge.sendText).not.toHaveBeenCalled();
    });

    it('is not sent without Photon credentials', async () => {
      const { bridge, service } = createSendService(connectionRow());
      bridge.isConfigured.mockReturnValue(false);

      await expect(
        service.sendDirectMessageToUser('org_1', 'user_1', 'Your schedule ran', reason),
      ).resolves.toEqual({ delivered: false, reason: 'integration_not_configured' });
      expect(bridge.sendText).not.toHaveBeenCalled();
    });
  });
});
