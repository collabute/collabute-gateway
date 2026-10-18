import { z } from 'zod';

export const SUPPORT_REQUEST_TYPES = ['support', 'feedback', 'enterprise', 'grant'] as const;
export type SupportRequestType = (typeof SUPPORT_REQUEST_TYPES)[number];

export const createSupportRequestSchema = z.object({
  type: z.enum(SUPPORT_REQUEST_TYPES),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(320),
  description: z.string().trim().min(20).max(1200),
  website: z.string().max(120).optional().default(''),
});

export type CreateSupportRequestInput = z.infer<typeof createSupportRequestSchema>;

export const supportReplySchema = z.object({
  message: z.string().trim().min(1).max(10_000),
});
