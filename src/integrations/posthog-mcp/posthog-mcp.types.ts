export interface PosthogProjectOption {
  id: string;
  name: string;
  organizationId: string | null;
  organizationName: string | null;
}

export interface PosthogMcpStatus {
  connected: boolean;
  status: 'disconnected' | 'connected' | 'error';
  connectedUser: string | null;
  organizationId: string | null;
  organizationName: string | null;
  projectId: string | null;
  projectName: string | null;
  lastValidationError: string | null;
  availableProjects: PosthogProjectOption[];
}

export interface PosthogMcpConfig {
  posthogAccessToken?: string;
  posthogRefreshToken?: string;
  posthogTokenType?: string;
  posthogExpiresAt?: string;
  posthogScope?: string;
  posthogOAuthClientId?: string;
  posthogOAuthClientSecret?: string;
  posthogMcpResource?: string;
  posthogConnectedUser?: string;
  posthogOrganizationId?: string;
  posthogOrganizationName?: string;
  posthogProjectId?: string;
  posthogProjectName?: string;
  posthogAvailableProjects?: PosthogProjectOption[];
  posthogLastValidationError?: string | null;
}
