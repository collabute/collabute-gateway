import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';

export interface JiraOAuthCallbackInput {
  code?: string;
  state?: string;
  error?: string;
}

export interface JiraOAuthState {
  organizationId: string;
  userId: string;
  nonce: string;
  signature: string;
  returnTo?: OAuthReturnTarget;
}

export interface JiraOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
  scope: string;
}

/**
 * Atlassian accessible-resources response.
 * Returns the list of Jira Cloud sites the user has granted access to.
 */
export interface JiraCloudResource {
  id: string; // cloudId
  url: string; // e.g., "https://myorg.atlassian.net"
  name: string;
  scopes: string[];
  avatarUrl?: string;
}

export interface JiraWorkspaceStatus {
  isConnected: boolean;
  cloudId?: string;
  siteUrl?: string;
  siteName?: string;
  defaultProjectId?: string;
  defaultProjectName?: string;
  installedAt?: Date;
  lastSyncedAt?: string | null;
  lastSyncError?: string | null;
}

export interface JiraProjectResponse {
  id: string;
  projectId: string;
  name: string;
  key: string;
}

export interface JiraProjectSearchResponse {
  values?: Array<{
    id: string;
    name: string;
    key: string;
  }>;
  errorMessages?: string[];
}
