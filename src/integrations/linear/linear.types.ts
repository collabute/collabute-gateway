import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';

export type LinearOAuthReturnTarget = OAuthReturnTarget | 'desktop';

export interface LinearOAuthCallbackInput {
  code?: string;
  state?: string;
  error?: string;
}

export interface OAuthState {
  type: 'user' | 'agent';
  organizationId: string;
  userId: string;
  nonce: string;
  signature: string;
  returnTo?: LinearOAuthReturnTarget;
}

export interface LinearOAuthTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

export interface LinearViewerData {
  id: string;
  name: string;
  email?: string | null;
  organization: {
    id: string;
    name: string;
    urlKey?: string;
  };
}

export interface LinearViewerResponse {
  data?: {
    viewer?: LinearViewerData;
  };
  errors?: Array<{
    message: string;
  }>;
}

export interface LinearTeamsResponse {
  data?: {
    teams?: {
      nodes?: Array<{
        id: string;
        name: string;
        key: string;
      }>;
    };
  };
  errors?: Array<{
    message: string;
  }>;
}

export interface LinearWorkspaceStatus {
  isConnected: boolean;
  organizationName?: string;
  defaultTeamId?: string;
  defaultTeamName?: string;
  installedAt?: Date;
  lastSyncedAt?: string | null;
  lastSyncError?: string | null;
}

export interface LinearTeamResponse {
  id: string;
  teamId: string;
  name: string;
  key: string;
}

export interface AgentInstallationStatus {
  installed: boolean;
  linearOrganizationName?: string;
  isActive?: boolean;
}
