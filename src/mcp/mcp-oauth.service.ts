import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { DrizzleService } from '@/database/drizzle.service';
import { mcpOauthDeviceCodes, mcpOauthRefreshTokens } from '@/database/schema';
import { ConfigService } from '@/config/config.service';
import {
  AGENT_TOKEN_SCOPES,
  type AgentTokenScope,
} from '@/agent-tokens/agent-tokens.service';

const DEVICE_CODE_LENGTH = 48;
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USER_CODE_LENGTH = 8;

@Injectable()
export class McpOAuthService {
  private readonly audience = 'collabute-mcp';

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  async startDeviceAuthorization(input: {
    clientName?: string;
    scopes?: string[];
  }): Promise<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete: string;
    expiresIn: number;
    interval: number;
  }> {
    const scopes = this.normalizeScopes(input.scopes);
    const deviceCode = randomBytes(DEVICE_CODE_LENGTH).toString('base64url');
    const userCode = this.generateUserCode();
    const expiresIn = this.configService.get('MCP_OAUTH_DEVICE_CODE_TTL_SECONDS');
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    await this.drizzle.db.insert(mcpOauthDeviceCodes).values({
      deviceCodeHash: this.hashSecret(deviceCode),
      userCode,
      clientName: input.clientName?.trim() || null,
      requestedScopes: scopes,
      status: 'pending',
      expiresAt,
    });

    const verificationUri = `${this.issuer()}/api/mcp/oauth/device/approve`;

    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete: `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
      expiresIn,
      interval: 5,
    };
  }

  async approveDeviceAuthorization(input: {
    userCode: string;
    userId: string;
    organizationId: string;
  }): Promise<{
    approved: true;
  }> {
    const userCode = input.userCode.trim().toUpperCase();
    if (!userCode) {
      throw new BadRequestException('userCode is required');
    }

    const [updated] = await this.drizzle.db
      .update(mcpOauthDeviceCodes)
      .set({
        status: 'approved',
        approvedAt: new Date(),
        userId: input.userId,
        organizationId: input.organizationId,
      })
      .where(
        and(
          eq(mcpOauthDeviceCodes.userCode, userCode),
          eq(mcpOauthDeviceCodes.status, 'pending'),
          gt(mcpOauthDeviceCodes.expiresAt, new Date()),
        ),
      )
      .returning({ id: mcpOauthDeviceCodes.id });

    if (updated) {
      return { approved: true };
    }

    const [record] = await this.drizzle.db
      .select({
        status: mcpOauthDeviceCodes.status,
        expiresAt: mcpOauthDeviceCodes.expiresAt,
      })
      .from(mcpOauthDeviceCodes)
      .where(eq(mcpOauthDeviceCodes.userCode, userCode))
      .limit(1);

    if (!record) {
      throw new BadRequestException('Invalid user code');
    }

    if (record.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('Device code expired');
    }

    if (record.status !== 'pending') {
      throw new BadRequestException('Device code is no longer pending');
    }

    return { approved: true };
  }

  async exchangeDeviceCode(input: {
    deviceCode: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
    scope: string;
  }> {
    const hashedDeviceCode = this.hashSecret(input.deviceCode);

    // Atomic consume: only one concurrent caller can move approved -> consumed.
    const [consumed] = await this.drizzle.db
      .update(mcpOauthDeviceCodes)
      .set({
        status: 'consumed',
        consumedAt: new Date(),
      })
      .where(
        and(
          eq(mcpOauthDeviceCodes.deviceCodeHash, hashedDeviceCode),
          eq(mcpOauthDeviceCodes.status, 'approved'),
          isNull(mcpOauthDeviceCodes.consumedAt),
          gt(mcpOauthDeviceCodes.expiresAt, new Date()),
        ),
      )
      .returning({
        id: mcpOauthDeviceCodes.id,
        requestedScopes: mcpOauthDeviceCodes.requestedScopes,
        clientName: mcpOauthDeviceCodes.clientName,
        userId: mcpOauthDeviceCodes.userId,
        organizationId: mcpOauthDeviceCodes.organizationId,
      });

    if (!consumed) {
      const [pending] = await this.drizzle.db
        .select()
        .from(mcpOauthDeviceCodes)
        .where(
          and(
            eq(mcpOauthDeviceCodes.deviceCodeHash, hashedDeviceCode),
            eq(mcpOauthDeviceCodes.status, 'pending'),
            gt(mcpOauthDeviceCodes.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (pending) {
        throw new BadRequestException({
          error: 'authorization_pending',
          error_description: 'User has not approved this device code yet',
        });
      }

      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid or expired device code',
      });
    }

    if (!consumed.userId || !consumed.organizationId) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Approved device code is missing subject context',
      });
    }

    const scopes = (consumed.requestedScopes as AgentTokenScope[]) ?? [...AGENT_TOKEN_SCOPES];
    const tokens = await this.issueTokens({
      userId: consumed.userId,
      organizationId: consumed.organizationId,
      scopes,
      clientName: consumed.clientName ?? undefined,
    });

    return {
      accessToken: tokens.accessToken,
      tokenType: 'Bearer',
      expiresIn: tokens.expiresIn,
      refreshToken: tokens.refreshToken,
      scope: scopes.join(' '),
    };
  }

  async refresh(input: {
    refreshToken: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
    scope: string;
  }> {
    const hashedRefreshToken = this.hashSecret(input.refreshToken);

    // Atomic rotation: revoke old refresh token in the same statement used to claim it.
    const [match] = await this.drizzle.db
      .update(mcpOauthRefreshTokens)
      .set({
        revokedAt: new Date(),
        lastUsedAt: new Date(),
      })
      .where(
        and(
          eq(mcpOauthRefreshTokens.tokenHash, hashedRefreshToken),
          isNull(mcpOauthRefreshTokens.revokedAt),
          gt(mcpOauthRefreshTokens.expiresAt, new Date()),
        ),
      )
      .returning({
        id: mcpOauthRefreshTokens.id,
        clientName: mcpOauthRefreshTokens.clientName,
        scopes: mcpOauthRefreshTokens.scopes,
        userId: mcpOauthRefreshTokens.userId,
        organizationId: mcpOauthRefreshTokens.organizationId,
      });

    if (!match) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      });
    }

    const scopes = (match.scopes as AgentTokenScope[]) ?? [...AGENT_TOKEN_SCOPES];
    const tokens = await this.issueTokens({
      userId: match.userId,
      organizationId: match.organizationId,
      scopes,
      clientName: match.clientName ?? undefined,
    });

    return {
      accessToken: tokens.accessToken,
      tokenType: 'Bearer',
      expiresIn: tokens.expiresIn,
      refreshToken: tokens.refreshToken,
      scope: scopes.join(' '),
    };
  }

  authenticateAccessToken(token: string): {
    tokenId: string;
    userId: string;
    organizationId: string;
    scopes: AgentTokenScope[];
  } {
    const claims = this.verifyJwt(token);
    const scopes = this.normalizeScopes(claims.scp);

    return {
      tokenId: `oauth_${claims.jti}`,
      userId: claims.sub,
      organizationId: claims.org,
      scopes,
    };
  }

  getAuthorizationServerMetadata() {
    const base = this.issuer();
    return {
      issuer: base,
      token_endpoint: `${base}/api/mcp/oauth/token`,
      device_authorization_endpoint: `${base}/api/mcp/oauth/device/start`,
      grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...AGENT_TOKEN_SCOPES],
      response_types_supported: [],
    };
  }

  getBearerAuthenticateHeader(): string {
    const base = this.issuer();
    return `Bearer realm="collabute-mcp", error="invalid_token", authorization_uri="${base}/api/mcp/oauth/device/start", token_uri="${base}/api/mcp/oauth/token"`;
  }

  private async issueTokens(input: {
    userId: string;
    organizationId: string;
    scopes: AgentTokenScope[];
    clientName?: string;
  }): Promise<{
    accessToken: string;
    expiresIn: number;
    refreshToken: string;
  }> {
    const expiresIn = this.configService.get('MCP_OAUTH_ACCESS_TOKEN_TTL_SECONDS');
    const refreshTtlDays = this.configService.get('MCP_OAUTH_REFRESH_TOKEN_TTL_DAYS');

    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: this.issuer(),
      aud: this.audience,
      sub: input.userId,
      org: input.organizationId,
      scp: input.scopes,
      iat: now,
      exp: now + expiresIn,
      jti: randomUUID(),
    };

    const accessToken = this.signJwt(payload);
    const refreshToken = `clbt_mcp_rt_${randomBytes(30).toString('base64url')}`;
    const refreshExpiresAt = new Date(Date.now() + refreshTtlDays * 24 * 60 * 60 * 1000);

    await this.drizzle.db.insert(mcpOauthRefreshTokens).values({
      tokenHash: this.hashSecret(refreshToken),
      clientName: input.clientName ?? null,
      scopes: input.scopes,
      expiresAt: refreshExpiresAt,
      userId: input.userId,
      organizationId: input.organizationId,
    });

    return { accessToken, expiresIn, refreshToken };
  }

  private normalizeScopes(scopes?: string[]): AgentTokenScope[] {
    const fallback = [...AGENT_TOKEN_SCOPES];
    if (!scopes || scopes.length === 0) return fallback;

    const normalized = Array.from(new Set(scopes.map((scope) => scope.trim()).filter(Boolean)));
    const invalid = normalized.filter(
      (scope): scope is string => !AGENT_TOKEN_SCOPES.includes(scope as AgentTokenScope),
    );

    if (invalid.length > 0) {
      throw new BadRequestException(`Unsupported scopes: ${invalid.join(', ')}`);
    }

    return normalized as AgentTokenScope[];
  }

  private generateUserCode(): string {
    let output = '';
    for (let i = 0; i < USER_CODE_LENGTH; i += 1) {
      output += USER_CODE_ALPHABET[Math.floor(Math.random() * USER_CODE_ALPHABET.length)];
    }
    return output;
  }

  private hashSecret(secret: string): string {
    return createHmac('sha256', this.jwtSecret()).update(secret).digest('base64url');
  }

  private signJwt(payload: Record<string, unknown>): string {
    const secret = this.jwtSecret();
    const header = { alg: 'HS256', typ: 'JWT' };
    const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
    const encodedPayload = this.base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');
    return `${signingInput}.${signature}`;
  }

  private verifyJwt(token: string): {
    jti: string;
    sub: string;
    org: string;
    scp?: string[];
    exp: number;
    aud: string;
    iss: string;
  } {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Invalid access token');
    }

    const [encodedHeader, encodedPayload, signature] = parts;
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSignature = createHmac('sha256', this.jwtSecret())
      .update(signingInput)
      .digest('base64url');

    const a = Buffer.from(signature);
    const b = Buffer.from(expectedSignature);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid access token signature');
    }

    let parsed: {
      jti?: string;
      sub?: string;
      org?: string;
      scp?: string[];
      exp?: number;
      aud?: string;
      iss?: string;
    };
    try {
      const payloadRaw = Buffer.from(encodedPayload, 'base64url').toString('utf8');
      parsed = JSON.parse(payloadRaw) as {
        jti?: string;
        sub?: string;
        org?: string;
        scp?: string[];
        exp?: number;
        aud?: string;
        iss?: string;
      };
    } catch {
      throw new UnauthorizedException('Invalid access token payload');
    }

    if (!parsed.jti || !parsed.sub || !parsed.org || !parsed.exp || !parsed.aud || !parsed.iss) {
      throw new UnauthorizedException('Invalid access token claims');
    }

    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedException('Access token expired');
    }

    if (parsed.aud !== this.audience || parsed.iss !== this.issuer()) {
      throw new UnauthorizedException('Invalid access token audience/issuer');
    }

    return {
      jti: parsed.jti,
      sub: parsed.sub,
      org: parsed.org,
      scp: parsed.scp,
      exp: parsed.exp,
      aud: parsed.aud,
      iss: parsed.iss,
    };
  }

  private base64UrlEncode(input: string): string {
    return Buffer.from(input, 'utf8').toString('base64url');
  }

  private jwtSecret(): string {
    return this.configService.get('MCP_OAUTH_JWT_SECRET') ?? this.configService.get('WORKOS_ACTIONS_SECRET');
  }

  private issuer(): string {
    return (
      this.configService.get('API_URL') ??
      this.configService.get('APP_URL') ??
      'https://api.collabute.com'
    );
  }
}
