import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';
import type { McpConnectorAuthMode } from './mcp-connector-providers';

export type McpConnectorReturnTarget = OAuthReturnTarget | 'desktop' | 'desktop-dev';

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

/**
 * The provider could not be reached or answered with a temporary failure
 * (timeout, 429, 5xx, network error). The connection is left as is; retry.
 */
export class McpConnectorUnavailableError extends Error {
  constructor(public readonly provider: string) {
    super(`${provider} connector is temporarily unavailable`);
  }
}

export type McpConnectorClaimFailure = 'invalid' | 'expired' | 'forbidden';

/** A pending connection could not be claimed by the signed-in user. */
export class McpConnectorClaimError extends Error {
  constructor(public readonly reason: McpConnectorClaimFailure) {
    super(
      reason === 'forbidden'
        ? 'This connection was started by a different Collabute account'
        : reason === 'expired'
          ? 'This connection link has expired. Please connect again.'
          : 'This connection link is invalid or was already used',
    );
  }
}
