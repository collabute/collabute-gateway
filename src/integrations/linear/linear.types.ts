import { z } from 'zod';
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

export interface AgentInstallation {
  id: string;
  organizationId: string;
  linearAppUserId: string;
  linearOrganizationId: string;
  linearOrganizationName: string | null;
  accessToken: string;
  webhookSecret?: string | null;
  teamIds: string[];
  isActive: boolean;
}

const AgentIssueSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().optional(),
});

const AgentSessionSchema = z.object({
  id: z.string(),
  promptContext: z.string().optional(),
  issue: AgentIssueSchema.optional(),
});

const AgentActivitySchema = z.object({
  id: z.string().optional(),
  body: z.string().optional(),
});

export const AgentSessionWebhookSchema = z.object({
  action: z.enum(['created', 'prompted']),
  appUserId: z.string(),
  guidance: z.string().optional(),
  agentSession: AgentSessionSchema,
  agentActivity: AgentActivitySchema.optional(),
});

export type AgentSessionWebhook = z.infer<typeof AgentSessionWebhookSchema>;

export interface AgentChatRequest {
  message: string;
  conversationId: string;
  history: Array<unknown>;
  linearContext?: {
    issueId: string;
    issueIdentifier: string;
    issueTitle: string;
    issueDescription?: string;
  };
}

export interface ChatStreamEvent {
  type: string;
  content?: string;
  toolName?: string;
  toolArgs?: unknown;
  result?: unknown;
  error?: string;
}

export type AgentActivityContent =
  | {
      type: 'thought';
      body: string;
    }
  | {
      type: 'action';
      action: string;
      parameter: string;
      result?: string;
    }
  | {
      type: 'elicitation';
      body: string;
    }
  | {
      type: 'response';
      body: string;
    }
  | {
      type: 'error';
      body: string;
    };

export interface LinearActivityCreateResponse {
  data?: {
    agentActivityCreate?: {
      success: boolean;
      agentActivity?: {
        id: string;
      };
    };
  };
  errors?: Array<{
    message: string;
  }>;
}
