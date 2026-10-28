import type { AgentTokenScope } from '@/agent/agent-tokens/agent-tokens.service';
import type { Config } from '@/core/config/config.types';

/**
 * How Collabute obtains an OAuth client for a remote MCP server:
 * - `dcr`: dynamic client registration (RFC 7591) against the discovered
 *   authorization server; the registration is persisted and reused.
 * - `preregistered`: a confidential client created by hand in the vendor's
 *   console, read from config (no DCR). Used for servers such as Slack's.
 */
export type McpConnectorAuthMode = 'dcr' | 'preregistered';

type StringConfigKey = {
  [K in keyof Config]: Config[K] extends string | undefined ? K : never;
}[keyof Config];

export interface McpConnectorProviderDefinition {
  /** Stable id used in routes, storage and the `<id>.` tool namespace. */
  id: string;
  displayName: string;
  /** Streamable HTTP MCP endpoint; also the OAuth `resource` (RFC 8707). */
  serverUrl: string;
  authMode: McpConnectorAuthMode;
  /** OAuth scopes to request. Empty = let the authorization server apply its default. */
  scopes: string[];
  /** Agent token scope required for read-only tools (MCP `readOnlyHint: true`). */
  readScope: AgentTokenScope;
  /** Agent token scope required for every other tool (writes need confirmation upstream). */
  writeScope: AgentTokenScope;
  /** Required when authMode is `preregistered`. */
  clientIdConfigKey?: StringConfigKey;
  clientSecretConfigKey?: StringConfigKey;
  /** How a pre-registered client authenticates at the token endpoint. Default `client_secret_post`. */
  tokenEndpointAuthMethod?: 'client_secret_post' | 'client_secret_basic';
}

/**
 * Remote MCP servers users can connect to. Adding a provider is one entry
 * here (plus its read/write scopes in AGENT_TOKEN_SCOPES). A pre-registered
 * confidential client looks like:
 *
 *   {
 *     id: 'slack',
 *     displayName: 'Slack',
 *     serverUrl: 'https://mcp.slack.com/mcp',
 *     authMode: 'preregistered',
 *     clientIdConfigKey: 'SLACK_MCP_CLIENT_ID',
 *     clientSecretConfigKey: 'SLACK_MCP_CLIENT_SECRET',
 *     ...
 *   }
 */
export const MCP_CONNECTOR_PROVIDERS = [
  {
    id: 'linear',
    displayName: 'Linear',
    serverUrl: 'https://mcp.linear.app/mcp',
    authMode: 'dcr',
    scopes: [],
    readScope: 'linear:read',
    writeScope: 'linear:write',
  },
] as const satisfies readonly McpConnectorProviderDefinition[];

export type McpConnectorProviderId = (typeof MCP_CONNECTOR_PROVIDERS)[number]['id'];

export function findMcpConnectorProvider(
  id: string,
  providers: readonly McpConnectorProviderDefinition[] = MCP_CONNECTOR_PROVIDERS,
): McpConnectorProviderDefinition | undefined {
  return providers.find((provider) => provider.id === id);
}
