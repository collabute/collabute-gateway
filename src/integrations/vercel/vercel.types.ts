import { z } from 'zod';
import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';

export interface VercelOAuthTokenResponse {
  access_token: string;
  token_type: string;
  scope?: string;
  expires_in?: number;
  refresh_token?: string;
}

export interface VercelUserInfoResponse {
  user?: {
    id?: string;
    username?: string;
    email?: string;
    name?: string;
  };
}

export interface VercelConnectionStatus {
  isConnected: boolean;
  defaultTeamId?: string;
  accountName?: string;
  accountEmail?: string;
  scope?: string[];
  capabilities?: {
    billingRead: boolean;
    runtimeLogsRead: boolean;
    deploymentsRead: boolean;
  };
  expiresAt?: Date;
  installedAt?: Date;
}

export interface VercelConnectionRecord {
  organizationId: string;
  installedBy: string | null;
  installedAt: Date | null;
  accountName?: string;
}

export interface VercelOAuthState {
  v?: 1;
  organizationId: string;
  userId: string;
  appUrl?: string;
  timestamp: number;
  nonce: string;
  returnTo?: OAuthReturnTarget;
}

export interface VercelCallbackMetadata {
  configurationId?: string;
  teamId?: string;
  source?: string;
  next?: string;
  currentProjectId?: string;
  externalId?: string;
}

export interface VercelCallbackResult {
  status: 'linked' | 'pending';
  organizationId?: string;
  installedBy?: string | null;
  pendingId?: string;
  redirectUrl: string;
  metadata: VercelCallbackMetadata;
}

export interface VercelPendingLinkPayload {
  token: VercelOAuthTokenResponse;
  userInfo: VercelUserInfoResponse;
  metadata: VercelCallbackMetadata;
  createdAt: string;
}

export type VercelPendingLinkStatusType = 'pending' | 'claimed' | 'expired' | 'not_found';

export interface VercelPendingLinkStatus {
  status: VercelPendingLinkStatusType;
  pendingId: string;
  redirectUrl?: string;
}

export const VercelOAuthCallbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  configurationId: z.string().optional(),
  teamId: z.string().optional(),
  next: z.string().optional(),
  source: z.string().optional(),
  currentProjectId: z.string().optional(),
  'external-id': z.string().optional(),
});

export type VercelOAuthCallbackInput = z.infer<typeof VercelOAuthCallbackSchema>;
