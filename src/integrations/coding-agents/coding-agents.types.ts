import { z } from 'zod';
import { CODING_AGENT_PROVIDERS } from '@/database/schema';

/** Public Tembo API. Validate and launch must use this same host. */
export const TEMBO_API_BASE = 'https://api.tembo.io';

export const CodingAgentProviderSchema = z.enum(CODING_AGENT_PROVIDERS);
export type CodingAgentProviderId = z.infer<typeof CodingAgentProviderSchema>;

export const CodingAgentConnectSchema = z.object({
  apiKey: z.string().trim().min(1),
  displayName: z.string().trim().min(1).max(80).optional(),
  isDefault: z.boolean().optional(),
});

export const CodingAgentValidateSchema = z.object({
  apiKey: z.string().trim().min(1),
});

export interface CodingAgentConnectionStatus {
  connected: boolean;
  provider: CodingAgentProviderId;
  displayName: string | null;
  validatedAt: string | null;
  lastError: string | null;
  isDefault: boolean;
}

export interface CodingAgentValidateResult {
  valid: boolean;
  displayName: string | null;
  error: string | null;
}
