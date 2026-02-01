import { z } from 'zod';

export const completePersonalOnboardingSchema = z.object({
  name: z.string().min(2).max(100),
  role: z.string().min(2).max(100),
});

export type CompletePersonalOnboardingDto = z.infer<typeof completePersonalOnboardingSchema>;
