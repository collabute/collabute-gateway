import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { users } from '@/database/schema';
import { eq } from 'drizzle-orm';
import { createDecipheriv } from 'crypto';
import type { ISessionValidator } from '../interfaces/session-validator.interface';
import type { SealedSession, SessionUser, VerifiedSessionMetadata } from '../types';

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

interface WorkOSAccessTokenPayload extends JWTPayload {
  sub: string;
  client_id: string;
  sid?: string;
  org_id?: string;
  role?: string;
  permissions?: string[];
}

@Injectable()
export class WorkOSSessionValidatorService implements ISessionValidator {
  private readonly logger = new Logger(WorkOSSessionValidatorService.name);
  private readonly cookiePassword: Buffer;
  private readonly jwks: JWTVerifyGetKey;
  private readonly workosIssuers: Set<string>;
  private readonly workosClientId: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
  ) {
    const cookiePasswordEnv = this.configService.get('WORKOS_COOKIE_PASSWORD');
    if (cookiePasswordEnv.length < 32) {
      throw new Error('WORKOS_COOKIE_PASSWORD must be at least 32 characters');
    }
    this.cookiePassword = Buffer.from(cookiePasswordEnv.slice(0, 32));
    this.workosClientId = this.configService.get('WORKOS_CLIENT_ID');
    this.jwks = createRemoteJWKSet(
      new URL(`https://api.workos.com/sso/jwks/${this.workosClientId}`),
    );
    this.workosIssuers = this.resolveWorkOSIssuers();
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

  async getVerifiedSessionId(token: string | undefined): Promise<string | null> {
    return (await this.getVerifiedSessionMetadata(token))?.sid ?? null;
  }

  async getVerifiedSessionMetadata(
    token: string | undefined,
  ): Promise<VerifiedSessionMetadata | null> {
    if (!token) return null;
    const payload = await this.verifyBearerPayload(token);
    if (
      !payload ||
      typeof payload.sid !== 'string' ||
      payload.sid.length === 0 ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    return {
      sid: payload.sid,
      userId: payload.sub,
      organizationId: payload.org_id,
      issuedAt: new Date(payload.iat * 1000),
      expiresAt: new Date(payload.exp * 1000),
    };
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

  private async validateBearerToken(token: string): Promise<SessionUser | null> {
    const payload = await this.verifyBearerPayload(token);
    if (!payload) {
      return null;
    }

    return await this.buildSessionUserFromVerifiedPayload(payload);
  }

  private async verifyBearerPayload(token: string): Promise<WorkOSAccessTokenPayload | null> {
    try {
      this.logger.debug('Validating bearer token');

      const { payload } = await jwtVerify(token, this.jwks, {
        algorithms: ['RS256'],
      });

      if (!this.isTrustedIssuer(payload.iss)) {
        this.logger.warn('Bearer token validation failed: unexpected "iss" claim value');
        return null;
      }

      if (!this.isWorkOSAccessTokenPayload(payload) || payload.client_id !== this.workosClientId) {
        this.logger.debug('Bearer token missing required WorkOS claims');
        return null;
      }

      return payload;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Bearer token validation failed: ${errorMessage}`);
      return null;
    }
  }

  private resolveWorkOSIssuers(): Set<string> {
    const configuredIssuer = this.configService.get('WORKOS_JWT_ISSUER');
    const issuers = [
      'https://api.workos.com',
      `https://api.workos.com/user_management/${this.workosClientId}`,
      configuredIssuer,
    ].filter((issuer): issuer is string => typeof issuer === 'string' && issuer.length > 0);

    return new Set(issuers.map((issuer) => this.normalizeIssuer(issuer)));
  }

  private normalizeIssuer(issuer: string): string {
    return issuer.replace(/\/+$/, '');
  }

  private isTrustedIssuer(issuer: unknown): issuer is string {
    if (typeof issuer !== 'string' || issuer.length === 0) return false;
    return this.workosIssuers.has(this.normalizeIssuer(issuer));
  }

  private isWorkOSAccessTokenPayload(payload: JWTPayload): payload is WorkOSAccessTokenPayload {
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) return false;
    if (typeof payload.client_id !== 'string' || payload.client_id.length === 0) return false;
    if (payload.sid !== undefined && typeof payload.sid !== 'string') return false;
    if (payload.org_id !== undefined && typeof payload.org_id !== 'string') return false;
    if (payload.role !== undefined && typeof payload.role !== 'string') return false;
    if (
      payload.permissions !== undefined &&
      (!Array.isArray(payload.permissions) ||
        !payload.permissions.every((permission) => typeof permission === 'string'))
    ) {
      return false;
    }
    return true;
  }

  private async buildSessionUserFromVerifiedPayload(
    payload: WorkOSAccessTokenPayload,
  ): Promise<SessionUser | null> {
    const verifiedSession = this.metadataFromPayload(payload);
    const [dbUser] = await this.drizzle.db
      .select()
      .from(users)
      .where(eq(users.id, payload.sub))
      .limit(1);

    const organizationId =
      payload.org_id ??
      (await this.fetchUserOrganization(payload.sub, this.configService.get('WORKOS_API_KEY')));

    if (dbUser) {
      return {
        id: dbUser.id,
        workosId: payload.sub,
        email: dbUser.email,
        name: dbUser.name,
        image: dbUser.image,
        organizationId,
        ...(verifiedSession ? { verifiedSession } : {}),
      };
    }

    const userData = await this.fetchWorkOSUser(payload.sub);
    if (!userData) return null;

    return {
      id: userData.id,
      workosId: userData.id,
      email: userData.email,
      name: [userData.first_name, userData.last_name].filter(Boolean).join(' ') || null,
      image: userData.profile_picture_url,
      organizationId,
      ...(verifiedSession ? { verifiedSession } : {}),
    };
  }

  private metadataFromPayload(payload: WorkOSAccessTokenPayload): VerifiedSessionMetadata | null {
    if (
      typeof payload.sid !== 'string' ||
      !payload.sid ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }
    return {
      sid: payload.sid,
      userId: payload.sub,
      organizationId: payload.org_id,
      issuedAt: new Date(payload.iat * 1000),
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  private async fetchWorkOSUser(userId: string): Promise<WorkOSUser | null> {
    const apiKey = this.configService.get('WORKOS_API_KEY');
    const response = await fetch(`https://api.workos.com/user_management/users/${userId}`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });

    if (!response.ok) {
      this.logger.debug(`WorkOS user lookup failed after JWT verification: ${response.status}`);
      return null;
    }

    return (await response.json()) as WorkOSUser;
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
