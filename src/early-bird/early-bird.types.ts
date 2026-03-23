import { z } from 'zod';
import type {
  EarlyBirdDetectedPlatform,
  EarlyBirdRequestedPlatform,
} from '@/database/schema/early-bird';

export const EARLY_BIRD_DETECTED_PLATFORMS = [
  'mac',
  'windows',
  'linux',
  'ios',
  'android',
  'unknown',
] as const satisfies readonly EarlyBirdDetectedPlatform[];

export const EARLY_BIRD_REQUESTED_PLATFORMS = ['windows'] as const satisfies readonly EarlyBirdRequestedPlatform[];

export const createEarlyBirdSignupSchema = z.object({
  email: z.string().trim().email().max(320).transform((value) => value.toLowerCase()),
  source: z.string().trim().min(1).max(120),
  detectedPlatform: z.enum(EARLY_BIRD_DETECTED_PLATFORMS),
  requestedPlatform: z.enum(EARLY_BIRD_REQUESTED_PLATFORMS),
  website: z.string().max(120).optional().default(''),
});

export type CreateEarlyBirdSignupDto = z.infer<typeof createEarlyBirdSignupSchema>;

export type EarlyBirdSignupStatus = 'subscribed' | 'already_joined';

export interface EarlyBirdSignupResponse {
  success: true;
  status: EarlyBirdSignupStatus;
}
