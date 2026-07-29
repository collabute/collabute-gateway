import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { BrowserCompanionController } from './browser-companion.controller';

describe('BrowserCompanionController speaker observation boundary', () => {
  const companion = {
    speakerObservations: jest.fn(),
  };
  const controller = new BrowserCompanionController(companion as never);

  beforeEach(() => jest.clearAllMocks());

  it('keeps invalid credentials distinct from invalid observation payloads', () => {
    expect(() => controller.speakerObservations(undefined, {})).toThrow(UnauthorizedException);
    expect(() => controller.speakerObservations(`Bearer cbc_${'a'.repeat(43)}`, {})).toThrow(
      BadRequestException,
    );
    expect(companion.speakerObservations).not.toHaveBeenCalled();
  });

  it('forwards a validated name-only batch', () => {
    const body = {
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      observationSessionId: '748c9a9e-b6c7-4e0c-b50d-a1565420f601',
      detectorVersion: 'meet-v2',
      batchId: '5533f4a5-1a8f-4f4a-a4f1-b643ec701269',
      events: [
        {
          eventId: '58f381b4-f0f3-4e14-aa1b-d00a7e2bba89',
          sequence: 1,
          type: 'ACTIVE_SPEAKER_CHANGED' as const,
          observedAt: 1_750_000_000_000,
          displayName: 'Alice Chen',
        },
      ],
    };
    companion.speakerObservations.mockReturnValue({ accepted: 1 });

    expect(controller.speakerObservations(`Bearer cbc_${'a'.repeat(43)}`, body)).toEqual({
      accepted: 1,
    });
    expect(companion.speakerObservations).toHaveBeenCalledWith(`cbc_${'a'.repeat(43)}`, body);
  });
});
