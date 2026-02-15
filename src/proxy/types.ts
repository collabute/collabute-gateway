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
}
