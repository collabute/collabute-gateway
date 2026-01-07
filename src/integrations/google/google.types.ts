/**
 * Google Calendar Integration Types
 */

export type TokenSource = 'workos' | 'direct';

export interface GoogleCalendarConnectionStatus {
  connected: boolean;
  email: string | null;
  scopes: string[];
  lastSyncedAt: string | null;
  error: string | null;
  tokenSource: TokenSource | null;
}

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scope: string;
}

export interface GoogleUserInfo {
  id: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export interface GetAccessTokenRequest {
  userId: string;
}

export interface GetAccessTokenResponse {
  accessToken: string;
  expiresAt: string;
}

/**
 * Google Calendar API scopes
 * @see https://developers.google.com/calendar/api/auth
 */
export const GOOGLE_CALENDAR_SCOPES = {
  /** Read-only access to calendar events */
  CALENDAR_READONLY: 'https://www.googleapis.com/auth/calendar.readonly',
  /** Read-only access to calendar list */
  CALENDAR_EVENTS_READONLY: 'https://www.googleapis.com/auth/calendar.events.readonly',
} as const;

/** Scopes required for calendar integration */
export const REQUIRED_CALENDAR_SCOPES = [GOOGLE_CALENDAR_SCOPES.CALENDAR_READONLY] as const;
