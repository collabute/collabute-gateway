import { CODING_AGENT_PROVIDERS, type CodingAgentProvider } from '@/database/schema';
import { isCodingAgentProvider } from '@/integrations/coding-agents/coding-agents.types';

export interface CodingAgentConnectionSummary {
  provider: string;
  isDefault: boolean;
  validatedAt: Date | null;
  lastError: string | null;
}

/**
 * The provider to use when the caller didn't pick one: the default connection,
 * then any other, in Cursor → Tembo → Devin order. Connections whose key was
 * rejected only win when nothing healthy is left, so preflight can explain it.
 */
export function pickDefaultCodingAgent(
  connections: CodingAgentConnectionSummary[],
): CodingAgentProvider | null {
  const known = connections
    .filter(
      (
        connection,
      ): connection is CodingAgentConnectionSummary & {
        provider: CodingAgentProvider;
      } => isCodingAgentProvider(connection.provider),
    )
    .sort(
      (a, b) =>
        CODING_AGENT_PROVIDERS.indexOf(a.provider) - CODING_AGENT_PROVIDERS.indexOf(b.provider),
    );
  const healthy = known.filter((connection) => connection.validatedAt && !connection.lastError);

  const pick =
    healthy.find((connection) => connection.isDefault) ??
    healthy[0] ??
    known.find((connection) => connection.isDefault) ??
    known[0];
  return pick?.provider ?? null;
}
