import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { users } from '@/database/schema';
import { eq } from 'drizzle-orm';
import { createDecipheriv } from 'crypto';
import type { ISessionValidator } from '../interfaces/session-validator.interface';
import type { SealedSession, SessionUser } from '../types';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

@Injectable()
export class WorkOSSessionValidatorService implements ISessionValidator {
  private readonly logger = new Logger(WorkOSSessionValidatorService.name);
  private readonly cookiePassword: Buffer;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
  ) {
    const cookiePasswordEnv = this.configService.get('WORKOS_COOKIE_PASSWORD');
    if (cookiePasswordEnv.length < 32) {
      throw new Error('WORKOS_COOKIE_PASSWORD must be at least 32 characters');
    }
    this.cookiePassword = Buffer.from(cookiePasswordEnv.slice(0, 32));
  }

  async validateSession(sealedSession: string | undefined): Promise<SessionUser | null> {
    if (!sealedSession) {
      return null;
    }

    try {
      const session = this.unsealSession(sealedSession);

      if (Date.now() > session.expiresAt) {
        this.logger.debug('Session expired');
        return null;
      }

      const [dbUser] = await this.drizzle.db
        .select()
        .from(users)
        .where(eq(users.id, session.userId))
        .limit(1);

      if (!dbUser) {
        this.logger.debug('User not found in database');
        return null;
      }

      return {
        id: dbUser.id,
        workosId: session.userId,
        email: dbUser.email,
        name: dbUser.name,
        image: dbUser.image,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`validateSession failed: ${errorMessage}`);
      return null;
    }
  }

  private unsealSession(sealed: string): SealedSession {
    const data = Buffer.from(sealed, 'base64');

    if (data.length < IV_LENGTH + AUTH_TAG_LENGTH) {
      throw new UnauthorizedException('Invalid session');
    }

    const iv = data.subarray(0, IV_LENGTH);
    const authTag = data.subarray(data.length - AUTH_TAG_LENGTH);
    const encrypted = data.subarray(IV_LENGTH, data.length - AUTH_TAG_LENGTH);

    const decipher = createDecipheriv(ALGORITHM, this.cookiePassword, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);

    return JSON.parse(decrypted.toString('utf8')) as SealedSession;
  }
}
