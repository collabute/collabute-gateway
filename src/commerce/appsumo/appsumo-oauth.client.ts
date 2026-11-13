import { APPSUMO_LICENSE_URL, APPSUMO_TOKEN_URL } from './appsumo.types';

const REQUEST_TIMEOUT_MS = 10_000;

export interface AppSumoOAuthCredentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface AppSumoOAuthLicense {
  licenseKey: string;
  status: string | null;
}

export class AppSumoOAuthError extends Error {}

async function readJson(response: Response, step: string): Promise<Record<string, unknown>> {
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body) {
    throw new AppSumoOAuthError(`AppSumo ${step} failed with HTTP ${response.status}`);
  }
  return body;
}

/**
 * OAuth code exchange (licensing__connect): POST the code to /openid/token/,
 * then GET /openid/license_key/ with the access token.
 */
export async function fetchAppSumoLicense(
  code: string,
  credentials: AppSumoOAuthCredentials,
): Promise<AppSumoOAuthLicense> {
  const tokenResponse = await fetch(APPSUMO_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      code,
      redirect_uri: credentials.redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const token = await readJson(tokenResponse, 'token exchange');
  if (typeof token.access_token !== 'string' || !token.access_token) {
    throw new AppSumoOAuthError(
      `AppSumo token exchange returned no access token${token.error ? ` (${String(token.error)})` : ''}`,
    );
  }

  const licenseUrl = new URL(APPSUMO_LICENSE_URL);
  licenseUrl.searchParams.set('access_token', token.access_token);
  const licenseResponse = await fetch(licenseUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const license = await readJson(licenseResponse, 'license lookup');
  if (typeof license.license_key !== 'string' || !license.license_key.trim()) {
    throw new AppSumoOAuthError('AppSumo license lookup returned no license_key');
  }

  return {
    licenseKey: license.license_key.trim(),
    status: typeof license.status === 'string' ? license.status : null,
  };
}
