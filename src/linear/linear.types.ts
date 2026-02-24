import { z } from 'zod';

// ============================================================================
// OAuth Types
// ============================================================================

/**
 * Unified OAuth state that supports both user and agent flows.
 * The `type` field differentiates which flow initiated the OAuth.
 */
export interface OAuthState {
  type: 'user' | 'agent';
  organizationId: string;
  userId: string;
  nonce: string;
  signature: string;
}

/**
 * Legacy OAuth state (for backwards compatibility with existing callbacks)
 */
export interface LegacyOAuthState {
  organizationId: string;
  userId: string;
  nonce: string;
  signature: string;
}

export interface LinearOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in?: number;
  scope?: string;
}

// ============================================================================
// Linear Viewer Response Types
// ============================================================================

export interface LinearOrganization {
  id: string;
  name: string;
  urlKey: string;
}

export interface LinearViewer {
  id: string;
  name: string;
  email: string;
  organization: LinearOrganization;
}

export interface LinearViewerResponse {
  data?: {
    viewer: LinearViewer;
  };
  errors?: Array<{ message: string }>;
}

// Helper type for non-null viewer data
export type LinearViewerData = NonNullable<LinearViewerResponse['data']>['viewer'];

// ============================================================================
// Workspace Status Types
// ============================================================================

export interface LinearWorkspaceStatus {
  isConnected: boolean;
  organizationName?: string;
  defaultTeamId?: string;
  defaultTeamName?: string;
  installedAt?: Date;
}

export interface AgentInstallationStatus {
  installed: boolean;
  linearOrganizationName?: string;
  isActive?: boolean;
}

// ============================================================================
// Agent Types (from linear-agent module)
// ============================================================================

export type AgentActivityType = 'thought' | 'action' | 'elicitation' | 'response' | 'error';

export interface AgentActivityThought {
  type: 'thought';
  body: string;
}

export interface AgentActivityAction {
  type: 'action';
  action: string;
  parameter: string;
  result?: string;
}

export interface AgentActivityElicitation {
  type: 'elicitation';
  body: string;
}

export interface AgentActivityResponse {
  type: 'response';
  body: string;
}

export interface AgentActivityError {
  type: 'error';
  body: string;
}

export type AgentActivityContent =
  | AgentActivityThought
  | AgentActivityAction
  | AgentActivityElicitation
  | AgentActivityResponse
  | AgentActivityError;

// Agent Session webhook payloads
export const AgentSessionWebhookSchema = z.object({
  type: z.literal('AgentSessionEvent'),
  action: z.enum(['created', 'prompted']),
  createdAt: z.string(),
  organizationId: z.string(),
  oauthClientId: z.string(),
  appUserId: z.string(),
  agentSession: z.object({
    id: z.string(),
    promptContext: z.string().optional(),
    issue: z
      .object({
        id: z.string(),
        identifier: z.string(),
        title: z.string(),
        description: z.string().optional(),
      })
      .optional(),
    comment: z
      .object({
        id: z.string(),
        body: z.string(),
      })
      .optional(),
  }),
  agentActivity: z
    .object({
      id: z.string(),
      body: z.string().optional(),
    })
    .optional(),
  guidance: z.string().optional(),
  previousComments: z.array(z.unknown()).optional(),
});

export type AgentSessionWebhook = z.infer<typeof AgentSessionWebhookSchema>;

export interface AgentInstallation {
  id: string;
  organizationId: string;
  linearAppUserId: string;
  linearOrganizationId: string;
  linearOrganizationName: string | null;
  accessToken: string;
  webhookSecret: string | null;
  teamIds: string[];
  isActive: boolean;
}

export interface AgentSession {
  id: string;
  linearSessionId: string;
  installationId: string;
  linearIssueId: string | null;
  linearIssueIdentifier: string | null;
  linearIssueTitle: string | null;
  status: 'ACTIVE' | 'COMPLETED' | 'ERROR' | 'AWAITING_INPUT';
  conversationId: string | null;
  errorMessage: string | null;
}

// Chat request for meeting service
export interface AgentChatRequest {
  message: string;
  conversationId: string;
  history: Array<{
    role: 'user' | 'assistant';
    content: string;
  }>;
  linearContext?: {
    issueId: string;
    issueIdentifier: string;
    issueTitle: string;
    issueDescription?: string;
    teamId?: string;
  };
}

// Chat stream events from meeting service
export interface ChatStreamEvent {
  type:
    | 'chunk'
    | 'tool_call'
    | 'tool_result'
    | 'done'
    | 'error'
    | 'retrieval_summary'
    | 'sources_used'
    | 'fallback_used';
  content?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  error?: string;
}

export interface LinearActivityCreateResponse {
  data?: {
    agentActivityCreate: {
      success: boolean;
      agentActivity?: {
        id: string;
      };
    };
  };
  errors?: Array<{ message: string }>;
}

// ============================================================================
// Controller Input Schemas
// ============================================================================

export const LinearOAuthCallbackSchema = z.object({
  code: z.string(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export type LinearOAuthCallbackInput = z.infer<typeof LinearOAuthCallbackSchema>;
