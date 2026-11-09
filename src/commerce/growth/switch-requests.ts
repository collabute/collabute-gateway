import { z } from 'zod';

/** Most approvals the /switch offer gives out. */
export const SWITCH_REQUEST_LIMIT = 10;
/** Days of Pro an approved switcher gets. */
export const SWITCH_PRO_DAYS = 30;

export const SWITCH_APPS = ['Wispr Flow', 'Superwhisper', 'Granola', 'Otter.ai', 'Other'] as const;

export const createSwitchRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  app: z.enum(SWITCH_APPS),
  plan: z.string().trim().min(2).max(120),
  note: z.string().trim().max(400).optional(),
  // Honeypot: real people never fill it.
  website: z.string().max(200).optional().default(''),
});

export type CreateSwitchRequestInput = z.infer<typeof createSwitchRequestSchema>;

export const switchDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
});

export interface SwitchRequestAdminRow {
  id: string;
  name: string;
  email: string;
  app: string;
  plan: string;
  note: string | null;
  status: string;
  hasAccount: boolean;
  compUntil: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export interface SwitchRequestsOverview {
  limit: number;
  approved: number;
  requests: SwitchRequestAdminRow[];
}
