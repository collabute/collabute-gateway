import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const CAPTURE_BOT_AUTHORITY_VERSION = 'v1';
const CAPTURE_BOT_AUTHORITY_PURPOSE = 'BOT_OWNERSHIP';
const ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CAPABILITY_PATTERN =
  /^v1:[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{16,64}:[A-Za-z0-9_-]{16,64}:[A-Za-z0-9_-]{16,16384}$/;

export interface CaptureBotAuthorityBinding {
  organizationId: string;
  occurrenceId: string;
  ownershipId: string;
  generation: number;
}

interface CaptureBotAuthorityPayload extends CaptureBotAuthorityBinding {
  version: 1;
  purpose: typeof CAPTURE_BOT_AUTHORITY_PURPOSE;
  leaseToken: string;
}

export interface CaptureBotAuthorityKeyring {
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
}

export interface SealedCaptureBotAuthority {
  encryptedCapability: string;
  encryptionKeyId: string;
  capabilitySha256: string;
  leaseToken: string;
}

export interface StoredCaptureBotAuthority extends CaptureBotAuthorityBinding {
  status: 'ISSUED' | 'REVOKED';
  encryptedCapability: string;
  encryptionKeyId: string;
  capabilitySha256: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface CaptureBotAuthorityUseInput extends CaptureBotAuthorityBinding {
  ownershipLeaseTokenSha256: string | null;
  ownershipOwnerMode: 'BOT' | 'LOCAL_SYSTEM_AUDIO';
  ownershipState:
    | 'RESERVED'
    | 'CLAIMED'
    | 'ACTIVE'
    | 'RELEASING'
    | 'COMPLETED'
    | 'CANCELLED'
    | 'EXPIRED';
  ownershipLeaseExpiresAt: Date | null;
  authority: StoredCaptureBotAuthority;
  now: Date;
}

function fail(): never {
  // Never include a capability, token, ciphertext, or key material in errors.
  throw new Error('Capture bot authority is invalid');
}

function assertBinding(binding: CaptureBotAuthorityBinding): void {
  if (
    !ID_PATTERN.test(binding.organizationId) ||
    !ID_PATTERN.test(binding.occurrenceId) ||
    !ID_PATTERN.test(binding.ownershipId) ||
    !Number.isSafeInteger(binding.generation) ||
    binding.generation <= 0
  ) {
    fail();
  }
}

function authorityAad(binding: CaptureBotAuthorityBinding): Buffer {
  return Buffer.from(
    `collabute:meeting-capture-bot-authority:${CAPTURE_BOT_AUTHORITY_VERSION}:${binding.organizationId}:${binding.occurrenceId}:${binding.ownershipId}:${binding.generation}`,
    'utf8',
  );
}

function assertKeyring(keyring: CaptureBotAuthorityKeyring): Buffer {
  if (!KEY_ID_PATTERN.test(keyring.activeKeyId)) fail();
  const key = keyring.keys.get(keyring.activeKeyId);
  if (!key || key.length !== 32) fail();
  for (const [keyId, candidate] of keyring.keys) {
    if (!KEY_ID_PATTERN.test(keyId) || candidate.length !== 32) fail();
  }
  return key;
}

function decodeSegment(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) fail();
  try {
    return Buffer.from(value, 'base64url');
  } catch {
    fail();
  }
}

export function hashCaptureBotAuthorityLeaseToken(leaseToken: string): string {
  if (typeof leaseToken !== 'string' || leaseToken.length < 32 || leaseToken.length > 1024) fail();
  return createHash('sha256').update(leaseToken, 'utf8').digest('hex');
}

/**
 * Creates a fresh lease secret and seals it under a versioned AEAD envelope.
 * Key selection comes from an injected keyring so deploy configuration can
 * retain previous key IDs during rotation.
 */
export function sealCaptureBotAuthority(
  binding: CaptureBotAuthorityBinding,
  keyring: CaptureBotAuthorityKeyring,
): SealedCaptureBotAuthority {
  assertBinding(binding);
  const key = assertKeyring(keyring);
  const leaseToken = randomBytes(32).toString('base64url');
  const payload: CaptureBotAuthorityPayload = {
    version: 1,
    purpose: CAPTURE_BOT_AUTHORITY_PURPOSE,
    ...binding,
    leaseToken,
  };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(authorityAad(binding));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedCapability: [
      CAPTURE_BOT_AUTHORITY_VERSION,
      keyring.activeKeyId,
      iv.toString('base64url'),
      authTag.toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':'),
    encryptionKeyId: keyring.activeKeyId,
    capabilitySha256: hashCaptureBotAuthorityLeaseToken(leaseToken),
    leaseToken,
  };
}

/**
 * Opens the opaque server-side capability only after checking the authority's
 * persisted tenant/generation/state fence. The returned token is intentionally
 * an internal worker value and must never cross an API, outbox, provider
 * metadata, or logging boundary.
 */
export function unsealCaptureBotAuthority(
  input: CaptureBotAuthorityUseInput,
  keyring: CaptureBotAuthorityKeyring,
): string {
  assertBinding(input);
  const authority = input.authority;
  if (
    authority.status !== 'ISSUED' ||
    authority.revokedAt !== null ||
    authority.expiresAt.getTime() <= input.now.getTime() ||
    input.ownershipOwnerMode !== 'BOT' ||
    !['RESERVED', 'CLAIMED', 'ACTIVE', 'RELEASING'].includes(input.ownershipState) ||
    input.ownershipLeaseExpiresAt === null ||
    input.ownershipLeaseExpiresAt.getTime() <= input.now.getTime() ||
    authority.organizationId !== input.organizationId ||
    authority.occurrenceId !== input.occurrenceId ||
    authority.ownershipId !== input.ownershipId ||
    authority.generation !== input.generation ||
    !CAPABILITY_PATTERN.test(authority.encryptedCapability) ||
    !KEY_ID_PATTERN.test(authority.encryptionKeyId) ||
    !/^[0-9a-f]{64}$/.test(authority.capabilitySha256) ||
    authority.capabilitySha256 !== input.ownershipLeaseTokenSha256
  ) {
    fail();
  }

  const [version, keyId, ivEncoded, tagEncoded, ciphertextEncoded] =
    authority.encryptedCapability.split(':');
  if (version !== CAPTURE_BOT_AUTHORITY_VERSION || keyId !== authority.encryptionKeyId) fail();
  const key = keyring.keys.get(keyId);
  if (!key || key.length !== 32) fail();

  let decoded: unknown;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, decodeSegment(ivEncoded));
    decipher.setAAD(authorityAad(input));
    decipher.setAuthTag(decodeSegment(tagEncoded));
    const plaintext = Buffer.concat([
      decipher.update(decodeSegment(ciphertextEncoded)),
      decipher.final(),
    ]);
    decoded = JSON.parse(plaintext.toString('utf8'));
  } catch {
    fail();
  }

  const payload = decoded as Partial<CaptureBotAuthorityPayload>;
  if (
    payload?.version !== 1 ||
    payload?.purpose !== CAPTURE_BOT_AUTHORITY_PURPOSE ||
    payload.organizationId !== input.organizationId ||
    payload.occurrenceId !== input.occurrenceId ||
    payload.ownershipId !== input.ownershipId ||
    payload.generation !== input.generation ||
    typeof payload.leaseToken !== 'string' ||
    hashCaptureBotAuthorityLeaseToken(payload.leaseToken) !== authority.capabilitySha256
  ) {
    fail();
  }
  return payload.leaseToken;
}

export interface CaptureBotAuthorityCommandFence {
  botAuthorityId: string | null;
  occurrenceId: string | null;
  expectedOwnershipGeneration: number | null;
  actorKind: 'SYSTEM' | 'USER';
  targetKind: 'MANUAL' | 'CALENDAR' | 'SESSION' | 'GLOBAL';
}

/**
 * A BOT command carries only an opaque authority ID. Its tenant, occurrence,
 * and generation are enforced again by the composite database FK.
 */
export function assertCaptureBotAuthorityCommandFence(
  fence: CaptureBotAuthorityCommandFence,
): void {
  if (fence.botAuthorityId === null) return;
  if (
    !ID_PATTERN.test(fence.botAuthorityId) ||
    !fence.occurrenceId ||
    !ID_PATTERN.test(fence.occurrenceId) ||
    !Number.isSafeInteger(fence.expectedOwnershipGeneration) ||
    Number(fence.expectedOwnershipGeneration) <= 0 ||
    fence.actorKind !== 'SYSTEM' ||
    fence.targetKind === 'GLOBAL'
  ) {
    throw new Error('Capture bot authority command fence is invalid');
  }
}
