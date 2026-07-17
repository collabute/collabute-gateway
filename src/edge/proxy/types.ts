import type { Request, Response } from 'express';

export interface ProxyOptions {
  target: string;
  timeout?: number;
  headers?: Record<string, string>;
}

export interface ProxyContext {
  request: Request;
  response: Response;
  requestId: string;
  userId?: string;
  organizationId?: string;
  userEmail?: string;
  userName?: string;
  organizationName?: string;
  /** User role in the organization */
  userRole?: string;
  /** User permissions (comma-separated for header transport) */
  userPermissions?: string;
  captureSurface?: 'WEB' | 'DESKTOP' | 'BROWSER_EXTENSION' | 'LEGACY';
  captureClientSessionId?: string;
  captureInstallationIdSha256?: string;
  captureMembershipId?: string;
  captureProvenanceVersion?: number;
  captureProvenanceExpiresAt?: number;
  verifiedSessionExpiresAt?: number;
}
