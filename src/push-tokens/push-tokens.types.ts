import { z } from 'zod';

export const registerPushTokenSchema = z.object({
  token: z.string().min(32).max(1024),
  platform: z.enum(['ios', 'android']),
  bundleId: z.string().min(1).max(256),
  appVersion: z.string().min(1).max(64).optional(),
});

export type RegisterPushTokenInput = z.infer<typeof registerPushTokenSchema>;
