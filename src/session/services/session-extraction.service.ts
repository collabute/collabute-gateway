import { Injectable } from '@nestjs/common';
import type { Request } from 'express';

const SESSION_COOKIE_NAME = 'wos-session';

export interface TokenExtractionResult {
  token: string;
  source: 'bearer' | 'cookie';
}

@Injectable()
export class SessionExtractionService {
  /**
   * Extracts session token from request.
   * Priority depends on route:
   *   /api/* and /internal/* → Bearer first (desktop/service calls)
   *   Other routes → Cookie first (browser)
   */
  extractSessionToken(request: Request): string | undefined {
    return this.extractSessionTokenWithSource(request)?.token;
  }

  extractSessionTokenWithSource(request: Request): TokenExtractionResult | undefined {
    const path = request.path ?? '';
    const preferBearer = path.startsWith('/api/') || path.startsWith('/internal/');

    if (preferBearer) {
      return this.tryBearer(request) ?? this.tryCookie(request);
    }

    return this.tryCookie(request) ?? this.tryBearer(request);
  }

  private tryBearer(request: Request): TokenExtractionResult | undefined {
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return { token: authHeader.slice(7), source: 'bearer' };
    }
    return undefined;
  }

  private tryCookie(request: Request): TokenExtractionResult | undefined {
    const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];
    if (cookieToken) {
      return { token: cookieToken, source: 'cookie' };
    }
    return undefined;
  }
}
