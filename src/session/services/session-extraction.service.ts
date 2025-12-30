import { Injectable } from '@nestjs/common';
import type { Request } from 'express';

const SESSION_COOKIE_NAME = 'wos-session';

@Injectable()
export class SessionExtractionService {
  extractSessionToken(request: Request): string | undefined {
    const cookieToken = request.cookies?.[SESSION_COOKIE_NAME];

    if (cookieToken) {
      return cookieToken;
    }

    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7);
    }

    return undefined;
  }
}
