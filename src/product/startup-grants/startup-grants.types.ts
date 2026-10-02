import { z } from 'zod';

export const createStartupGrantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(320),
  company: z.string().trim().min(2).max(160),
  site: z.string().trim().min(3).max(300),
  website: z.string().max(200).optional().default(''),
});

export type CreateStartupGrantInput = z.infer<typeof createStartupGrantSchema>;
