import type { SessionUser, RequestUser, VerifiedSessionMetadata } from '../types';

export interface ISessionValidator {
  validateSession(sealedSession: string | undefined): Promise<SessionUser | null>;
  getVerifiedSessionId(token: string | undefined): Promise<string | null>;
  getVerifiedSessionMetadata(token: string | undefined): Promise<VerifiedSessionMetadata | null>;
}

export interface ISessionEnricher {
  enrichUser(sessionUser: SessionUser): Promise<RequestUser | null>;
}

export const SESSION_VALIDATOR = 'SESSION_VALIDATOR';
export const SESSION_ENRICHER = 'SESSION_ENRICHER';
