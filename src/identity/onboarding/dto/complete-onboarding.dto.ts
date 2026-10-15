import { z } from 'zod';

export const completeOnboardingSchema = z.object({
  name: z.string().min(2).max(100),
  companyName: z.string().min(2).max(100),
  role: z.string().min(2).max(100),
  referralCode: z.string().min(1).max(20).optional(),
  // From an affiliate link (collabute.ai/a/<code>).
  affiliateCode: z.string().min(1).max(64).optional(),
});

export type CompleteOnboardingDto = z.infer<typeof completeOnboardingSchema>;
