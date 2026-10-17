import { z } from 'zod';
import type { CalendarConnectionStatus, CaldavServerPreset } from '@/database/schema';

export const CALDAV_PRESETS = [
  'icloud',
  'fastmail',
  'yahoo',
  'zoho',
  'nextcloud',
  'generic',
] as const satisfies readonly CaldavServerPreset[];

/** Server-side source of truth for preset CalDAV roots. */
export const CALDAV_PRESET_URLS: Partial<Record<CaldavServerPreset, string>> = {
  icloud: 'https://caldav.icloud.com',
  fastmail: 'https://caldav.fastmail.com',
  yahoo: 'https://caldav.calendar.yahoo.com',
  // US data center; other regions are accepted as serverUrl (see ZOHO_HOST).
  zoho: 'https://calendar.zoho.com',
};

export const ZOHO_HOST = /^calendar\.zoho\.(com|eu|in|com\.au|com\.cn|jp|ca|sa|uk)$/;

export type CaldavErrorCode =
  | 'invalid_credentials'
  | 'server_not_found'
  | 'not_caldav'
  | 'needs_server_url'
  | 'rate_limited'
  | 'unknown';

export const createCaldavAccountSchema = z.object({
  preset: z.enum(CALDAV_PRESETS),
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
  serverUrl: z.string().trim().max(2048).optional(),
});

export const updateCaldavCalendarsSchema = z.object({
  calendars: z
    .array(
      z.object({
        id: z.string().min(1),
        syncEnabled: z.boolean().optional(),
        isDefaultForWrites: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const reauthCaldavAccountSchema = z.object({
  password: z.string().min(1).max(1024),
});

export const caldavCredentialsRequestSchema = z.object({
  userId: z.string().min(1),
  accountId: z.string().min(1).optional(),
});

export interface CaldavCalendarDto {
  id: string;
  url: string;
  displayName: string | null;
  color: string | null;
  readOnly: boolean;
  syncEnabled: boolean;
  isDefaultForWrites: boolean;
  lastSyncAt: string | null;
}

export interface CaldavAccountDto {
  id: string;
  preset: CaldavServerPreset;
  serverUrl: string;
  username: string;
  email: string | null;
  displayName: string | null;
  status: CalendarConnectionStatus;
  lastError: string | null;
  lastSyncAt: string | null;
  calendars: CaldavCalendarDto[];
}

export interface CaldavCredentialsDto {
  id: string;
  serverUrl: string;
  principalUrl: string | null;
  calendarHomeUrl: string | null;
  username: string;
  password: string;
}

export interface DiscoveredCaldavCalendar {
  url: string;
  displayName: string | null;
  color: string | null;
  timezone: string | null;
  readOnly: boolean;
}

export interface DiscoveredCaldavAccount {
  serverUrl: string;
  principalUrl: string;
  calendarHomeUrl: string;
  email: string | null;
  displayName: string | null;
  calendars: DiscoveredCaldavCalendar[];
}
