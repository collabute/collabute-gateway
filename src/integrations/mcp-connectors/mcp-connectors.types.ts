import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';
import type { McpConnectorAuthMode } from './mcp-connector-providers';

export type McpConnectorReturnTarget = OAuthReturnTarget | 'desktop';

export type McpConnectorConnectionStatus = 'connected' | 'error' | 'disconnected';

export interface McpConnectorStatus {
  provider: string;
  displayName: string;
  serverUrl: string;
  authMode: McpConnectorAuthMode;
  /** False when the provider needs server config (e.g. a pre-registered client) that is missing. */
  available: boolean;
  connected: boolean;
  status: McpConnectorConnectionStatus;
  accountLabel: string | null;
  scopes: string[];
  connectedAt: string | null;
  lastError: string | null;
}

/** Stored (encrypted) OAuth client used for one connection. */
export interface McpConnectorClientCredentials {
  clientId: string;
  clientSecret?: string;
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
}

export interface McpConnectorOAuthMetadata {
  issuer: string;
  resource?: string;
  tokenEndpoint: string;
  revocationEndpoint?: string | null;
}

export class McpConnectorNotConnectedError extends Error {
  constructor(
    public readonly provider: string,
    public readonly reason: 'not_connected' | 'reconnect_required' = 'not_connected',
  ) {
    super(
      reason === 'reconnect_required'
        ? `${provider} connector needs to be reconnected`
        : `${provider} connector is not connected`,
    );
  }
}

export class McpConnectorConfigurationError extends Error {}
