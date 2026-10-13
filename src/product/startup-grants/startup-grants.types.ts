import { z } from 'zod';

export const createStartupGrantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(320),
  company: z.string().trim().min(2).max(160),
  site: z.string().trim().min(3).max(300),
  role: z.string().trim().max(60).optional(),
  teamSize: z.string().trim().max(20).optional(),
  stage: z.string().trim().max(40).optional(),
  backer: z.string().trim().max(160).optional(),
  useCase: z.string().trim().max(800).optional(),
  source: z.string().trim().max(60).optional(),
  website: z.string().max(200).optional().default(''),
});

export type CreateStartupGrantInput = z.infer<typeof createStartupGrantSchema>;

export const claimStartupGrantSchema = z.object({
  token: z.string().trim().min(20).max(200),
});
