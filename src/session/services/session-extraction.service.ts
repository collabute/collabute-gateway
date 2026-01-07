import { Injectable } from '@nestjs/common';
import type { Request } from 'express';

const SESSION_COOKIE_NAME = 'wos-session';

@Injectable()
export class SessionExtractionService {
  /**
   * Extracts session token from request in order of priority:
   * 1. Cookie (wos-session)
   * 2. Authorization header (Bearer token)
   */
  extractSessionToken(request: Request): string | undefined {
    // 1. Try cookie first
    const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];
    if (cookieToken) {
      return cookieToken;
    }

    // 2. Try Authorization header
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7);
    }

    return undefined;
  }
}
