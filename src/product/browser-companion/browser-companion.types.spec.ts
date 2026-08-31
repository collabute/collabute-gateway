import {
  browserCompanionCaptureSchema,
  browserCompanionSpeakerObservationsSchema,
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

  it('requires a UUID event, the signed-in Google account, and excludes unneeded browser payload fields', () => {
    expect(
      browserCompanionCaptureSchema.safeParse({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
        signedInEmail: 'muperdev@gmail.com',
      }).success,
    ).toBe(true);
    expect(
      browserCompanionCaptureSchema.safeParse({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
      }).success,
    ).toBe(false);
    expect(
      browserCompanionCaptureSchema.safeParse({
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        eventId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
        signedInEmail: 'muperdev@gmail.com',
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

  it('accepts bounded name-only speaker observations and rejects Meet identifiers', () => {
    const input = {
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      captureId: 'capture-1',
      observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
      detectorVersion: 'meet-v2',
      batchId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
      events: [
        {
          eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
          sequence: 1,
          type: 'ACTIVE_SPEAKER_CHANGED',
          observedAt: 1_750_000_000_000,
          displayName: 'Alice Chen',
        },
      ],
    };
    expect(browserCompanionSpeakerObservationsSchema.safeParse(input).success).toBe(true);
    expect(
      browserCompanionSpeakerObservationsSchema.safeParse({
        ...input,
        events: [{ ...input.events[0], participantId: 'meet-internal-id' }],
      }).success,
    ).toBe(false);
    expect(
      browserCompanionSpeakerObservationsSchema.safeParse({
        ...input,
        events: [{ ...input.events[0], displayName: 'alice@example.com' }],
      }).success,
    ).toBe(false);
    expect(
      browserCompanionSpeakerObservationsSchema.safeParse({
        ...input,
        events: [{ ...input.events[0], displayName: 'Alice <alice@example.com>' }],
      }).success,
    ).toBe(false);
    expect(
      browserCompanionSpeakerObservationsSchema.safeParse({
        ...input,
        events: [{ ...input.events[0], displayName: 'Alice @ Example' }],
      }).success,
    ).toBe(false);
  });
});
