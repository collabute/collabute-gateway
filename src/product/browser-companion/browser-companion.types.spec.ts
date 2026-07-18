import {
  browserCompanionCaptureSchema,
  exchangeBrowserCompanionPairingSchema,
  parseBrowserCompanionCredential,
} from './browser-companion.types';

describe('browser companion request boundary', () => {
  it('accepts only a canonical opaque bearer credential', () => {
    const credential = `cbc_${'a'.repeat(43)}`;
    expect(parseBrowserCompanionCredential(`Bearer ${credential}`)).toBe(credential);
    expect(parseBrowserCompanionCredential(`Bearer ${credential} `)).toBeNull();
    expect(parseBrowserCompanionCredential('Basic anything')).toBeNull();
  });

  it('requires a UUID event and excludes unneeded browser payload fields', () => {
    expect(
      browserCompanionCaptureSchema.safeParse({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
      }).success,
    ).toBe(true);
    expect(
      browserCompanionCaptureSchema.safeParse({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
        participants: ['not accepted'],
      }).success,
    ).toBe(false);
  });

  it('does not allow a trimmed or malformed pairing code', () => {
    expect(
      exchangeBrowserCompanionPairingSchema.safeParse({
        code: 'a'.repeat(32),
        extensionVersion: '0.1.0',
      }).success,
    ).toBe(true);
    expect(
      exchangeBrowserCompanionPairingSchema.safeParse({
        code: ` ${'a'.repeat(32)}`,
        extensionVersion: '0.1.0',
      }).success,
    ).toBe(false);
  });
});
