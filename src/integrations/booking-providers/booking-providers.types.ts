import type { BookingProvider } from '@/database/schema';

export type BookingWebhookStatus = 'active' | 'unavailable_plan' | 'error' | null;

export interface BookingProviderCapabilities {
  realtimeUpdates: boolean;
  scheduleMeetings: boolean;
  cancelMeetings: boolean;
  rescheduleMeetings: boolean;
  schedulingLinks: boolean;
}

export interface BookingProviderStatusDto {
  connected: boolean;
  // False when the provider is switched off or not configured; clients hide it.
  available: boolean;
  email?: string;
  displayName?: string;
  needsReauth?: boolean;
  webhookStatus?: BookingWebhookStatus;
  capabilities?: BookingProviderCapabilities;
}

export interface BookingAccessTokenResult {
  accessToken: string | null;
  error?: 'not_connected' | 'needs_reauth';
}

export interface BookingConnectionInput {
  userId: string;
  organizationId: string | null;
  provider: BookingProvider;
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number | null;
  scopes: string;
  externalUserId: string;
  externalOrganizationId: string | null;
  email: string | null;
  displayName: string | null;
  planTier?: string | null;
}

export interface BookingWebhookRegistration {
  webhookStatus: BookingWebhookStatus;
  webhookSubscriptionId: string | null;
  webhookSecret: string | null;
}

export interface ConsumedBookingOAuthState {
  userId: string;
  organizationId: string | null;
  redirectUri: string;
  returnUri: string;
  codeVerifier: string | null;
}
