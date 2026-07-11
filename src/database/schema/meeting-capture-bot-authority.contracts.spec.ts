import { readFileSync } from 'node:fs';
import { getTableConfig } from 'drizzle-orm/pg-core';
import {
  assertCaptureBotAuthorityCommandFence,
  hashCaptureBotAuthorityLeaseToken,
  sealCaptureBotAuthority,
  unsealCaptureBotAuthority,
} from './meeting-capture-bot-authority.contracts';
import { meetingCaptureBotAuthorities, meetingCaptureCommands } from './meeting-capture';
import { meetingCaptureBotAuthorityStatusEnum } from './enums';

const binding = {
  organizationId: 'org_1',
  occurrenceId: 'occurrence_1',
  ownershipId: 'ownership_1',
  generation: 2,
};
const keyring = {
  activeKeyId: 'primary_2026_07',
  keys: new Map([
    ['primary_2026_07', Buffer.alloc(32, 1)],
    ['retired_2026_06', Buffer.alloc(32, 2)],
  ]),
};
const now = new Date('2026-07-11T12:00:00.000Z');
const liveOwnershipFence = {
  ownershipOwnerMode: 'BOT' as const,
  ownershipState: 'ACTIVE' as const,
  ownershipLeaseExpiresAt: new Date(now.getTime() + 60_000),
};

describe('meeting capture bot authority contracts', () => {
  it('models an opaque, tenant-bound, versioned authority and command fence', () => {
    expect(meetingCaptureBotAuthorityStatusEnum.enumValues).toEqual(['ISSUED', 'REVOKED']);
    const authority = getTableConfig(meetingCaptureBotAuthorities);
    const commands = getTableConfig(meetingCaptureCommands);
    expect(authority.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'organization_id',
        'occurrence_id',
        'ownership_id',
        'generation',
        'encrypted_capability',
        'encryption_key_id',
        'capability_sha256',
      ]),
    );
    expect(authority.columns.map((column) => column.name)).not.toEqual(
      expect.arrayContaining(['lease_token', 'ownership_lease_token', 'capability_plaintext']),
    );
    expect(commands.columns.find((column) => column.name === 'bot_authority_id')).toMatchObject({
      notNull: false,
    });
    expect(commands.foreignKeys.map((key) => key.getName())).toContain(
      'capture_commands_bot_authority_fence_tenant_fk',
    );
    expect(authority.foreignKeys.map((key) => key.getName())).toEqual(
      expect.arrayContaining([
        'capture_bot_authorities_org_fk',
        'capture_bot_authorities_occurrence_tenant_fk',
        'capture_bot_authorities_ownership_tenant_fk',
      ]),
    );
  });

  it('serializes authority issue against ownership terminalization and keeps the tenant FK durable', () => {
    const migration = readFileSync('drizzle/0080_bent_doctor_doom.sql', 'utf8');
    expect(migration).toContain('capture_bot_authorities_ownership_tenant_fk');
    expect(migration).toContain(
      'FOREIGN KEY ("ownership_id","organization_id") REFERENCES "public"."meeting_capture_ownerships"("id","organization_id")',
    );
    expect(migration).toContain('FOR UPDATE;');
    expect(migration).toContain('capture_bot_authority_revoke_on_ownership_terminal_trigger');
    expect(migration).toContain(
      'AFTER UPDATE OF owner_mode, generation, lease_token_sha256, state',
    );
  });

  it('seals a fresh lease token with AAD-bound authenticated encryption', () => {
    const sealed = sealCaptureBotAuthority(binding, keyring);
    expect(sealed.encryptedCapability).toMatch(/^v1:primary_2026_07:/);
    expect(sealed.encryptedCapability).not.toContain(sealed.leaseToken);
    expect(sealed.capabilitySha256).toBe(hashCaptureBotAuthorityLeaseToken(sealed.leaseToken));

    expect(
      unsealCaptureBotAuthority(
        {
          ...binding,
          authority: {
            ...binding,
            status: 'ISSUED',
            encryptedCapability: sealed.encryptedCapability,
            encryptionKeyId: sealed.encryptionKeyId,
            capabilitySha256: sealed.capabilitySha256,
            expiresAt: new Date(now.getTime() + 60_000),
            revokedAt: null,
          },
          ownershipLeaseTokenSha256: sealed.capabilitySha256,
          ...liveOwnershipFence,
          now,
        },
        keyring,
      ),
    ).toBe(sealed.leaseToken);
  });

  it('rejects cross-tenant, stale, revoked, or tampered authority use without echoing secrets', () => {
    const sealed = sealCaptureBotAuthority(binding, keyring);
    const authority = {
      ...binding,
      status: 'ISSUED' as const,
      encryptedCapability: sealed.encryptedCapability,
      encryptionKeyId: sealed.encryptionKeyId,
      capabilitySha256: sealed.capabilitySha256,
      expiresAt: new Date(now.getTime() + 60_000),
      revokedAt: null,
    };
    expect(() =>
      unsealCaptureBotAuthority(
        {
          ...binding,
          organizationId: 'org_other',
          authority,
          ownershipLeaseTokenSha256: sealed.capabilitySha256,
          ...liveOwnershipFence,
          now,
        },
        keyring,
      ),
    ).toThrow('Capture bot authority is invalid');
    expect(() =>
      unsealCaptureBotAuthority(
        {
          ...binding,
          authority,
          ownershipLeaseTokenSha256: sealed.capabilitySha256,
          ...liveOwnershipFence,
          ownershipLeaseExpiresAt: new Date(now.getTime() - 1),
          now,
        },
        keyring,
      ),
    ).toThrow('Capture bot authority is invalid');
    expect(() =>
      unsealCaptureBotAuthority(
        {
          ...binding,
          authority: { ...authority, status: 'REVOKED' as const, revokedAt: now },
          ownershipLeaseTokenSha256: sealed.capabilitySha256,
          ...liveOwnershipFence,
          now,
        },
        keyring,
      ),
    ).toThrow('Capture bot authority is invalid');
    expect(() =>
      unsealCaptureBotAuthority(
        {
          ...binding,
          authority: { ...authority, encryptedCapability: `${authority.encryptedCapability}x` },
          ownershipLeaseTokenSha256: sealed.capabilitySha256,
          ...liveOwnershipFence,
          now,
        },
        keyring,
      ),
    ).toThrow('Capture bot authority is invalid');
  });

  it('allows only opaque system command provenance with a positive ownership generation', () => {
    expect(() =>
      assertCaptureBotAuthorityCommandFence({
        botAuthorityId: 'authority_1',
        occurrenceId: 'occurrence_1',
        expectedOwnershipGeneration: 3,
        actorKind: 'SYSTEM',
        targetKind: 'SESSION',
      }),
    ).not.toThrow();
    expect(() =>
      assertCaptureBotAuthorityCommandFence({
        botAuthorityId: 'authority_1',
        occurrenceId: 'occurrence_1',
        expectedOwnershipGeneration: 0,
        actorKind: 'SYSTEM',
        targetKind: 'SESSION',
      }),
    ).toThrow('Capture bot authority command fence is invalid');
    expect(() =>
      assertCaptureBotAuthorityCommandFence({
        botAuthorityId: 'authority_1',
        occurrenceId: 'occurrence_1',
        expectedOwnershipGeneration: 3,
        actorKind: 'USER',
        targetKind: 'SESSION',
      }),
    ).toThrow('Capture bot authority command fence is invalid');
  });
});
