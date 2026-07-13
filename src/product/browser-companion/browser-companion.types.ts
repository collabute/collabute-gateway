import { z } from 'zod';

const pairingCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24,128}$/);
const opaqueCredentialSchema = z.string().regex(/^cbc_[A-Za-z0-9_-]{32,128}$/);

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
  })
  .strict();

export function parseBrowserCompanionCredential(value: string | undefined): string | null {
  if (!value?.startsWith('Bearer ')) return null;
  const credential = value.slice('Bearer '.length);
  return opaqueCredentialSchema.safeParse(credential).success ? credential : null;
}

export type BrowserCompanionCaptureInput = z.infer<typeof browserCompanionCaptureSchema>;
export type ExchangeBrowserCompanionPairingInput = z.infer<
  typeof exchangeBrowserCompanionPairingSchema
>;
