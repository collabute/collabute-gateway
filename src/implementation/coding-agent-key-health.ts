import { and, eq } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { codingAgentConnections, type CodingAgentProvider } from '@/database/schema';
import { CODING_AGENT_LABELS } from '@/integrations/coding-agents/coding-agents.types';
import { CodingAgentApiError } from './adapters/parse-json-response';

export function codingAgentLabel(provider: CodingAgentProvider): string {
  return CODING_AGENT_LABELS[provider];
}

/** The vendor no longer accepts the key we have saved (revoked or rotated). */
export function isRejectedKeyError(error: unknown): error is CodingAgentApiError {
  return error instanceof CodingAgentApiError && error.status === 401;
}

/** Same phrasing as connect-time rejection, so clients map it to "replace the key". */
export function rejectedKeyMessage(provider: CodingAgentProvider): string {
  return `${codingAgentLabel(provider)} rejected this API key (401). Replace it in Integrations.`;
}

/**
 * Flags the saved connection so Integrations shows "Needs attention" instead
 * of a green check. Connecting a new key clears it.
 */
export async function markConnectionKeyRejected(
  drizzle: DrizzleService,
  organizationId: string,
  provider: CodingAgentProvider,
): Promise<void> {
  await drizzle.db
    .update(codingAgentConnections)
    .set({ lastError: rejectedKeyMessage(provider), updatedAt: new Date() })
    .where(
      and(
        eq(codingAgentConnections.organizationId, organizationId),
        eq(codingAgentConnections.provider, provider),
      ),
    );
}
