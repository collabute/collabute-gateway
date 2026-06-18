import type { ConfigService } from '@/core/config/config.service';

export function buildAllowedCorsOrigins(configService: ConfigService): string[] {
  const origins: string[] = [];

  const frontendUrl = configService.get('FRONTEND_URL');
  const appUrl = configService.get('APP_URL');
  const landingUrl = configService.get('LANDING_URL');

  if (frontendUrl) {
    origins.push(frontendUrl);
  }

  if (appUrl) {
    origins.push(appUrl);
  }

  if (landingUrl) {
    origins.push(landingUrl);
  }

  origins.push(
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
  );

  // Desktop app runs renderer on custom scheme in packaged builds.
  // Keep legacy schemes for backward compatibility.
  // NOTE: never include the literal 'null' origin here. Sandboxed iframes and
  // other opaque-origin contexts send `Origin: null`; reflecting it back with
  // credentials enabled would let those untrusted contexts make credentialed
  // requests. Only explicit, trusted origins/schemes belong in this list.
  origins.push('file://', 'collabute://', 'collabute-app://');

  return origins;
}

export function isAllowedCorsOrigin(origin: string, allowedOrigins: readonly string[]): boolean {
  return allowedOrigins.some((allowed) => {
    if (allowed.endsWith('://')) {
      return origin.startsWith(allowed);
    }
    return origin === allowed;
  });
}
