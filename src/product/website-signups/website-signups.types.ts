import { z } from 'zod';
import type {
  WebsiteSignupDetectedPlatform,
  WebsiteSignupRequestedPlatform,
} from '@/database/schema/website-signups';

export const WEBSITE_SIGNUP_DETECTED_PLATFORMS = [
  'mac',
  'windows',
  'linux',
  'ios',
  'android',
  'unknown',
] as const satisfies readonly WebsiteSignupDetectedPlatform[];

export const WEBSITE_SIGNUP_REQUESTED_PLATFORMS = [
  'mac',
  'windows',
] as const satisfies readonly WebsiteSignupRequestedPlatform[];

export const createWebsiteSignupSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .max(320)
    .transform((value) => value.toLowerCase()),
  source: z.string().trim().min(1).max(120),
  detectedPlatform: z.enum(WEBSITE_SIGNUP_DETECTED_PLATFORMS),
  requestedPlatform: z.enum(WEBSITE_SIGNUP_REQUESTED_PLATFORMS),
  pageUrl: z.string().trim().url().max(2048).optional(),
  referrer: z.string().trim().max(2048).optional(),
  website: z.string().max(120).optional().default(''),
});

export type CreateWebsiteSignupDto = z.infer<typeof createWebsiteSignupSchema>;

export type WebsiteSignupStatus = 'created' | 'updated';

export interface WebsiteSignupResponse {
  success: true;
  status: WebsiteSignupStatus;
}
