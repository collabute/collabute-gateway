import { z } from 'zod';

export const completeOnboardingSchema = z.object({
  name: z.string().min(2).max(100),
  companyName: z.string().min(2).max(100),
  role: z.string().min(2).max(100),
});

export type CompleteOnboardingDto = z.infer<typeof completeOnboardingSchema>;
