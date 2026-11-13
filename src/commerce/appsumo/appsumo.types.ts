import { z } from 'zod';
import type { PaidPersonalTier } from '@/commerce/billing/billing.types';

/** Licensing API v2 events (webhook__connect). `migrate` is sent for deal add-ons only. */
export const APPSUMO_EVENTS = [
  'purchase',
  'activate',
  'upgrade',
  'downgrade',
  'deactivate',
  'migrate',
] as const;
export type AppSumoEvent = (typeof APPSUMO_EVENTS)[number];

/** Deal 201176 (Collabute lifetime deal): tier 1/2/3 are Lite/Pro/Ultra, the same limits as the personal plans. */
export const APPSUMO_TIER_TO_PLAN: Readonly<Record<number, PaidPersonalTier>> = {
  1: 'lite',
  2: 'pro',
  3: 'ultra',
};

export function planForAppSumoTier(tier: number | null | undefined): PaidPersonalTier | null {
  return tier == null ? null : (APPSUMO_TIER_TO_PLAN[tier] ?? null);
}

const licenseKey = z.string().trim().min(1).max(200);

export const appsumoWebhookSchema = z.looseObject({
  license_key: licenseKey,
  prev_license_key: licenseKey.nullish(),
  parent_license_key: licenseKey.nullish(),
  event: z.string().trim().min(1).max(64),
  license_status: z.string().nullish(),
  event_timestamp: z.number().nullish(),
  created_at: z.number().nullish(),
  tier: z.number().int().nullish(),
  test: z.boolean().nullish(),
  partner_plan_name: z.string().nullish(),
  unit_quantity: z.number().nullish(),
  extra: z.looseObject({ reason: z.string().nullish() }).nullish(),
});
export type AppSumoWebhookPayload = z.infer<typeof appsumoWebhookSchema>;

export function isAppSumoEvent(event: string): event is AppSumoEvent {
  return (APPSUMO_EVENTS as readonly string[]).includes(event);
}

export const APPSUMO_TOKEN_URL = 'https://appsumo.com/openid/token/';
export const APPSUMO_LICENSE_URL = 'https://appsumo.com/openid/license_key/';
export const APPSUMO_REDIRECT_PATH = '/api/appsumo/oauth/redirect';
export const APPSUMO_CLAIM_PATH = '/api/appsumo/claim';
export const APPSUMO_CLAIM_COOKIE = 'appsumo_claim';
export const APPSUMO_CLAIM_TTL_MS = 30 * 60 * 1000;
