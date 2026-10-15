import { z } from 'zod';
import { CODING_AGENT_PROVIDERS } from '@/database/schema';

/** Public Tembo API. Validate and launch must use this same host. */
export const TEMBO_API_BASE = 'https://api.tembo.io';

/** Public Devin API (v3). Validate and launch must use this same host. */
export const DEVIN_API_BASE = 'https://api.devin.ai';

export const CodingAgentProviderSchema = z.enum(CODING_AGENT_PROVIDERS);
export type CodingAgentProviderId = z.infer<typeof CodingAgentProviderSchema>;

export const CODING_AGENT_LABELS: Record<CodingAgentProviderId, string> = {
  cursor: 'Cursor',
  tembo: 'Tembo',
  devin: 'Devin',
};

/** "Cursor, Tembo, or Devin", for user-facing copy. */
export const CODING_AGENT_NAMES = formatOrList(CODING_AGENT_PROVIDERS.map((p) => CODING_AGENT_LABELS[p]));

export function isCodingAgentProvider(value: unknown): value is CodingAgentProviderId {
  return typeof value === 'string' && (CODING_AGENT_PROVIDERS as readonly string[]).includes(value);
}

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
  /** The vendor refused the key itself, as opposed to an outage or rate limit. */
  rejected?: boolean;
}

function formatOrList(items: string[]): string {
  if (items.length <= 2) return items.join(' or ');
  return `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;
}
