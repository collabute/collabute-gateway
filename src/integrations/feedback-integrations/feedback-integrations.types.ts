import type {
  FeedbackProviderType,
  FeedbackSyncStatus,
} from '@/database/schema/feedback-integrations';

export interface IntegrationResponse {
  id: string;
  providerType: FeedbackProviderType;
  displayName: string | null;
  description: string | null;
  syncStatus: FeedbackSyncStatus;
  lastSyncedAt: Date | null;
  lastSyncItemCount: string | null;
  syncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProviderInfo {
  id: FeedbackProviderType;
  name: string;
  description: string;
  iconUrl?: string;
  authType: 'oauth2' | 'apiKey';
  scopes?: string[];
}

export interface OAuthInitiateResponse {
  authUrl: string;
  state: string;
}

export interface OAuthCallbackInput {
  code: string;
  state: string;
}

export const AVAILABLE_PROVIDERS: ProviderInfo[] = [
  {
    id: 'canny',
    name: 'Canny',
    description: 'Sync feature requests and feedback from Canny boards',
    authType: 'oauth2',
  },
  {
    id: 'uservoice',
    name: 'UserVoice',
    description: 'Import product feedback and feature votes from UserVoice',
    authType: 'oauth2',
  },
  {
    id: 'intercom',
    name: 'Intercom',
    description: 'Sync customer conversations and feedback from Intercom',
    authType: 'oauth2',
    scopes: ['read_conversations', 'read_users'],
  },
  {
    id: 'zendesk',
    name: 'Zendesk',
    description: 'Import support tickets and customer feedback from Zendesk',
    authType: 'oauth2',
  },
  {
    id: 'typeform',
    name: 'Typeform',
    description: 'Sync survey responses from Typeform',
    authType: 'oauth2',
  },
  {
    id: 'surveymonkey',
    name: 'SurveyMonkey',
    description: 'Import survey responses from SurveyMonkey',
    authType: 'oauth2',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Sync issues and discussions from GitHub repositories',
    authType: 'oauth2',
    scopes: ['repo:read', 'issues:read'],
  },
];

export function formatIntegrationResponse(integration: {
  id: string;
  providerType: string;
  displayName: string | null;
  description: string | null;
  syncStatus: string;
  lastSyncedAt: Date | null;
  lastSyncItemCount: string | null;
  syncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): IntegrationResponse {
  return {
    id: integration.id,
    providerType: integration.providerType as FeedbackProviderType,
    displayName: integration.displayName,
    description: integration.description,
    syncStatus: integration.syncStatus as FeedbackSyncStatus,
    lastSyncedAt: integration.lastSyncedAt,
    lastSyncItemCount: integration.lastSyncItemCount,
    syncError: integration.syncError,
    createdAt: integration.createdAt,
    updatedAt: integration.updatedAt,
  };
}
