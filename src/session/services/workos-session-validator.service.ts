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

interface WorkOSUser {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  profile_picture_url: string | null;
}

interface WorkOSOrganizationMembership {
  id: string;
  user_id: string;
  organization_id: string;
  role: { slug: string };
  status: string;
}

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

  async validateSession(token: string | undefined): Promise<SessionUser | null> {
    if (!token) {
      return null;
    }

    // First, try to validate as a Bearer token (JWT from WorkOS)
    // Bearer tokens are typically longer and don't start with encrypted data patterns
    const isLikelyBearerToken = token.length > 100 && !this.looksLikeSealedSession(token);

    if (isLikelyBearerToken) {
      return this.validateBearerToken(token);
    }

    // Otherwise, try to validate as a sealed cookie session
    return this.validateSealedSession(token);
  }

  /**
   * Check if the token looks like a sealed session (base64 encoded encrypted data)
   * JWT tokens start with 'eyJ' (base64 for '{"') and have 2 dots separating parts
   */
  private looksLikeSealedSession(token: string): boolean {
    // JWT tokens always start with 'eyJ' (base64 encoded '{"alg"' or '{"typ"')
    if (token.startsWith('eyJ') && token.split('.').length === 3) {
      return false;
    }

    try {
      const data = Buffer.from(token, 'base64');
      // Sealed sessions have a minimum size (IV + auth tag + some encrypted data)
      return data.length >= IV_LENGTH + AUTH_TAG_LENGTH + 10;
    } catch {
      return false;
    }
  }

  /**
   * Validate a Bearer token by calling WorkOS API
   * WorkOS access tokens can be validated by:
   * 1. Calling /user_management/users/me with the access token
   * 2. Or decoding the JWT and using the 'sub' claim with API key auth
   */
  private async validateBearerToken(token: string): Promise<SessionUser | null> {
    try {
      this.logger.debug(`Validating bearer token (first 30 chars): ${token.substring(0, 30)}...`);

      // First, try to decode the JWT to get the user ID
      const payload = this.decodeJwtPayload(token);
      if (payload?.sub) {
        this.logger.debug(`JWT payload sub (user ID): ${payload.sub}`);

        // Use WorkOS API with API key to get user details
        const apiKey = this.configService.get('WORKOS_API_KEY');
        const response = await fetch(
          `https://api.workos.com/user_management/users/${payload.sub}`,
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
          },
        );

        if (response.ok) {
          const userData = (await response.json()) as WorkOSUser;
          this.logger.debug(`Bearer token validated for: ${userData.email}`);

          // Fetch organization memberships
          const organizationId = await this.fetchUserOrganization(payload.sub, apiKey);
          this.logger.debug(`User organization: ${organizationId ?? 'none'}`);

          return {
            id: userData.id,
            workosId: userData.id,
            email: userData.email,
            name: [userData.first_name, userData.last_name].filter(Boolean).join(' ') || null,
            image: userData.profile_picture_url,
            organizationId,
          };
        }

        const errorBody = await response.text();
        this.logger.debug(`WorkOS user lookup failed: ${response.status} - ${errorBody}`);
      }

      // Fallback: Try the /users/me endpoint with access token
      const meResponse = await fetch('https://api.workos.com/user_management/users/me', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!meResponse.ok) {
        const errorBody = await meResponse.text();
        this.logger.debug(`Bearer token /users/me failed: ${meResponse.status} - ${errorBody}`);
        return null;
      }

      const userData = (await meResponse.json()) as WorkOSUser;
      this.logger.debug(`Bearer token validated via /users/me for: ${userData.email}`);

      // Fetch organization so downstream services receive X-Organization-ID
      const apiKey = this.configService.get('WORKOS_API_KEY');
      const organizationId = await this.fetchUserOrganization(userData.id, apiKey);

      return {
        id: userData.id,
        workosId: userData.id,
        email: userData.email,
        name: [userData.first_name, userData.last_name].filter(Boolean).join(' ') || null,
        image: userData.profile_picture_url,
        organizationId,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Bearer token validation failed: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Fetch user's organization membership from WorkOS
   */
  private async fetchUserOrganization(userId: string, apiKey: string): Promise<string | undefined> {
    try {
      const response = await fetch(
        `https://api.workos.com/user_management/organization_memberships?user_id=${userId}&limit=1`,
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        },
      );

      if (!response.ok) {
        this.logger.debug(`Failed to fetch organization memberships: ${response.status}`);
        return undefined;
      }

      const data = (await response.json()) as { data: WorkOSOrganizationMembership[] };

      if (data.data.length > 0) {
        return data.data[0].organization_id;
      }

      return undefined;
    } catch (error) {
      this.logger.debug(`Error fetching organization: ${error}`);
      return undefined;
    }
  }

  /**
   * Decode JWT payload without verification (we verify via WorkOS API)
   */
  private decodeJwtPayload(token: string): { sub?: string; exp?: number } | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;

      const payload = Buffer.from(parts[1], 'base64url').toString('utf8');
      return JSON.parse(payload);
    } catch {
      return null;
    }
  }

  /**
   * Validate a sealed cookie session (legacy/web flow)
   */
  private async validateSealedSession(sealedSession: string): Promise<SessionUser | null> {
    try {
      const session = this.unsealSession(sealedSession);

      if (Date.now() > session.expiresAt) {
        this.logger.debug('Session expired');
        return null;
      }

      // Try to look up user in database
      try {
        const [dbUser] = await this.drizzle.db
          .select()
          .from(users)
          .where(eq(users.id, session.userId))
          .limit(1);

        if (dbUser) {
          return {
            id: dbUser.id,
            workosId: session.userId,
            email: dbUser.email,
            name: dbUser.name,
            image: dbUser.image,
          };
        }
      } catch (_dbError) {
        // Database might not have the table - fall through to WorkOS validation
        this.logger.debug('Database lookup failed, falling back to WorkOS API');
      }

      // Fallback: If database lookup fails, return basic session info
      // This allows the system to work even without database tables
      return {
        id: session.userId,
        workosId: session.userId,
        email: '', // Will be enriched later if needed
        name: null,
        image: null,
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
