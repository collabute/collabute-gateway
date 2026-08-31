import { z } from 'zod';

const pairingCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24,128}$/);
const opaqueCredentialSchema = z.string().regex(/^cbc_[A-Za-z0-9_-]{32,128}$/);
const browserEmailMarker = /@/u;

export const exchangeBrowserCompanionPairingSchema = z
  .object({
    code: pairingCodeSchema,
    extensionVersion: z.string().trim().min(1).max(64),
  })
  .strict();

export const browserCompanionCaptureSchema = z
  .object({
    meetingUrl: z.string().trim().min(1).max(2048),
    eventId: z.string().uuid(),
    signedInEmail: z.string().trim().min(3).max(320).email(),
  })
  .strict();

const browserParticipantNameSchema = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => value === value.trim() && !/\p{Cc}/u.test(value))
  .refine((value) => !/(?:https?:\/\/|www\.|meet\.google\.com)/iu.test(value))
  .refine((value) => !browserEmailMarker.test(value));

const browserObservationBase = {
  eventId: z.string().uuid(),
  sequence: z.number().int().positive().max(2_147_483_647),
  observedAt: z.number().int().nonnegative(),
};

const browserSpeakerObservationSchema = z.union([
  z
    .object({
      ...browserObservationBase,
      type: z.literal('ACTIVE_SPEAKER_CHANGED'),
      displayName: browserParticipantNameSchema.nullable(),
    })
    .strict(),
  z
    .object({
      ...browserObservationBase,
      type: z.literal('PARTICIPANTS_SEEN'),
      participantNames: z.array(browserParticipantNameSchema).max(50),
      participantCount: z.number().int().nonnegative().max(500),
    })
    .strict()
    .superRefine((value, context) => {
      if (new Set(value.participantNames).size !== value.participantNames.length) {
        context.addIssue({
          code: 'custom',
          path: ['participantNames'],
          message: 'Names must be unique.',
        });
      }
    }),
  z.object({ ...browserObservationBase, type: z.literal('MEETING_ENDED') }).strict(),
]);

export const browserCompanionSpeakerObservationsSchema = z
  .object({
    meetingUrl: z
      .string()
      .max(2048)
      .refine((value) => /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/u.test(value)),
    captureId: z.string().trim().min(1).max(200).optional(),
    observationSessionId: z.string().uuid(),
    detectorVersion: z.string().trim().min(1).max(64),
    batchId: z.string().uuid(),
    events: z.array(browserSpeakerObservationSchema).min(1).max(20),
  })
  .strict();

export function parseBrowserCompanionCredential(value: string | undefined): string | null {
  if (!value?.startsWith('Bearer ')) return null;
  const credential = value.slice('Bearer '.length);
  return opaqueCredentialSchema.safeParse(credential).success ? credential : null;
}

export type BrowserCompanionCaptureInput = z.infer<typeof browserCompanionCaptureSchema>;
export type BrowserCompanionSpeakerObservationsInput = z.infer<
  typeof browserCompanionSpeakerObservationsSchema
>;
export type ExchangeBrowserCompanionPairingInput = z.infer<
  typeof exchangeBrowserCompanionPairingSchema
>;
