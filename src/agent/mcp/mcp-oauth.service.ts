import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { DrizzleService } from '@/database/drizzle.service';
import {
  mcpOauthAccessTokens,
  mcpOauthAuthCodes,
  mcpOauthDeviceCodes,
  mcpOauthGrants,
  mcpOauthRefreshTokens,
  member,
} from '@/database/schema';
import { ConfigService } from '@/core/config/config.service';
import {
  AGENT_TOKEN_SCOPES,
  DEFAULT_AGENT_TOKEN_SCOPES,
  RETIRED_AGENT_TOKEN_SCOPES,
  type AgentTokenScope,
} from '@/agent/agent-tokens/agent-tokens.service';

const DEVICE_CODE_LENGTH = 48;
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USER_CODE_LENGTH = 8;
const ACCESS_TOKEN_LENGTH = 36;
const REFRESH_TOKEN_LENGTH = 40;
const AUTH_CODE_LENGTH = 36;

@Injectable()
export class McpOAuthService {
  private readonly issuerUrl: string;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {
    this.issuerUrl = this.resolveIssuer();
  }

  async startDeviceAuthorization(input: {
    clientId?: string;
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
    const clientId = this.normalizeClientId(input.clientId, input.clientName, 'mcp-device-client');
    const deviceCode = randomBytes(DEVICE_CODE_LENGTH).toString('base64url');
    const userCode = this.generateUserCode();
    const expiresIn = this.configService.get('MCP_OAUTH_DEVICE_CODE_TTL_SECONDS');
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    await this.drizzle.db.insert(mcpOauthDeviceCodes).values({
      deviceCodeHash: this.hashSecret(deviceCode),
      userCode,
      clientId,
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

  async getPendingDeviceAuthorization(userCodeRaw: string): Promise<{
    clientId: string;
    clientName: string | null;
    scopes: AgentTokenScope[];
    expiresAt: Date;
    status: string;
  } | null> {
    const userCode = userCodeRaw.trim().toUpperCase();
    if (!userCode) return null;

    const [row] = await this.drizzle.db
      .select({
        clientId: mcpOauthDeviceCodes.clientId,
        clientName: mcpOauthDeviceCodes.clientName,
        requestedScopes: mcpOauthDeviceCodes.requestedScopes,
        expiresAt: mcpOauthDeviceCodes.expiresAt,
        status: mcpOauthDeviceCodes.status,
      })
      .from(mcpOauthDeviceCodes)
      .where(eq(mcpOauthDeviceCodes.userCode, userCode))
      .limit(1);

    if (!row) return null;

    return {
      clientId: row.clientId,
      clientName: row.clientName,
      scopes: this.normalizeScopes(row.requestedScopes),
      expiresAt: row.expiresAt,
      status: row.status,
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
      .returning({
        id: mcpOauthDeviceCodes.id,
        clientId: mcpOauthDeviceCodes.clientId,
        clientName: mcpOauthDeviceCodes.clientName,
        requestedScopes: mcpOauthDeviceCodes.requestedScopes,
      });

    if (updated) {
      const scopes = this.normalizeScopes(updated.requestedScopes);
      const grant = await this.findOrCreateGrant({
        clientId: updated.clientId,
        clientName: updated.clientName ?? undefined,
        userId: input.userId,
        organizationId: input.organizationId,
        scopes,
      });

      await this.drizzle.db
        .update(mcpOauthDeviceCodes)
        .set({ grantId: grant.id })
        .where(eq(mcpOauthDeviceCodes.id, updated.id));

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

  async authorizeCodeGrant(input: {
    clientId: string;
    clientName?: string;
    redirectUri: string;
    userId: string;
    organizationId: string;
    scopes?: string[];
    codeChallenge: string;
    codeChallengeMethod: 'S256';
  }): Promise<{ code: string; scope: string }> {
    const scopes = this.normalizeScopes(input.scopes);

    const grant = await this.findOrCreateGrant({
      clientId: input.clientId,
      clientName: input.clientName,
      userId: input.userId,
      organizationId: input.organizationId,
      scopes,
    });

    const code = `clbt_mcp_ac_${randomBytes(AUTH_CODE_LENGTH).toString('base64url')}`;
    const expiresIn = this.configService.get('MCP_OAUTH_AUTH_CODE_TTL_SECONDS');
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    await this.drizzle.db.insert(mcpOauthAuthCodes).values({
      codeHash: this.hashSecret(code),
      clientId: input.clientId,
      clientName: input.clientName ?? null,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: input.codeChallengeMethod,
      scopes,
      expiresAt,
      grantId: grant.id,
      organizationId: input.organizationId,
      userId: input.userId,
    });

    return { code, scope: scopes.join(' ') };
  }

  async exchangeAuthorizationCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
    scope: string;
  }> {
    const hashedCode = this.hashSecret(input.code);

    const [consumed] = await this.drizzle.db
      .update(mcpOauthAuthCodes)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(mcpOauthAuthCodes.codeHash, hashedCode),
          isNull(mcpOauthAuthCodes.consumedAt),
          gt(mcpOauthAuthCodes.expiresAt, new Date()),
        ),
      )
      .returning({
        id: mcpOauthAuthCodes.id,
        clientId: mcpOauthAuthCodes.clientId,
        clientName: mcpOauthAuthCodes.clientName,
        redirectUri: mcpOauthAuthCodes.redirectUri,
        codeChallenge: mcpOauthAuthCodes.codeChallenge,
        codeChallengeMethod: mcpOauthAuthCodes.codeChallengeMethod,
        scopes: mcpOauthAuthCodes.scopes,
        grantId: mcpOauthAuthCodes.grantId,
        userId: mcpOauthAuthCodes.userId,
        organizationId: mcpOauthAuthCodes.organizationId,
      });

    if (!consumed) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid or expired authorization code',
      });
    }

    if (consumed.clientId !== input.clientId || consumed.redirectUri !== input.redirectUri) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Authorization code does not match client or redirect URI',
      });
    }

    this.verifyPkce(consumed.codeChallengeMethod, consumed.codeChallenge, input.codeVerifier);

    const grant = await this.getActiveGrant(consumed.grantId);

    const scopes = this.normalizeScopes(consumed.scopes);
    const tokens = await this.issueTokens({
      userId: consumed.userId,
      organizationId: consumed.organizationId,
      clientId: consumed.clientId,
      clientName: consumed.clientName ?? undefined,
      scopes,
      grantId: grant.id,
    });

    return {
      accessToken: tokens.accessToken,
      tokenType: 'Bearer',
      expiresIn: tokens.expiresIn,
      refreshToken: tokens.refreshToken,
      scope: scopes.join(' '),
    };
  }

  async exchangeDeviceCode(input: { deviceCode: string }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
    scope: string;
  }> {
    const hashedDeviceCode = this.hashSecret(input.deviceCode);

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
        clientId: mcpOauthDeviceCodes.clientId,
        clientName: mcpOauthDeviceCodes.clientName,
        userId: mcpOauthDeviceCodes.userId,
        organizationId: mcpOauthDeviceCodes.organizationId,
        grantId: mcpOauthDeviceCodes.grantId,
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

    const scopes = this.normalizeScopes(consumed.requestedScopes);
    const grant = consumed.grantId
      ? await this.getActiveGrant(consumed.grantId)
      : await this.findOrCreateGrant({
          clientId: consumed.clientId,
          clientName: consumed.clientName ?? undefined,
          userId: consumed.userId,
          organizationId: consumed.organizationId,
          scopes,
        });

    const tokens = await this.issueTokens({
      userId: consumed.userId,
      organizationId: consumed.organizationId,
      scopes,
      clientId: consumed.clientId,
      clientName: consumed.clientName ?? undefined,
      grantId: grant.id,
    });

    return {
      accessToken: tokens.accessToken,
      tokenType: tokens.tokenType,
      expiresIn: tokens.expiresIn,
      refreshToken: tokens.refreshToken,
      scope: scopes.join(' '),
    };
  }

  async refresh(input: { refreshToken: string }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
    scope: string;
  }> {
    const hashedRefreshToken = this.hashSecret(input.refreshToken);

    const [match] = await this.drizzle.db
      .select({
        id: mcpOauthRefreshTokens.id,
        clientId: mcpOauthRefreshTokens.clientId,
        clientName: mcpOauthRefreshTokens.clientName,
        scopes: mcpOauthRefreshTokens.scopes,
        userId: mcpOauthRefreshTokens.userId,
        organizationId: mcpOauthRefreshTokens.organizationId,
        grantId: mcpOauthRefreshTokens.grantId,
        expiresAt: mcpOauthRefreshTokens.expiresAt,
        revokedAt: mcpOauthRefreshTokens.revokedAt,
        lastUsedAt: mcpOauthRefreshTokens.lastUsedAt,
      })
      .from(mcpOauthRefreshTokens)
      .where(eq(mcpOauthRefreshTokens.tokenHash, hashedRefreshToken))
      .limit(1);

    if (!match) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      });
    }

    if (match.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Refresh token expired',
      });
    }

    // Backward-compatibility for clients that still present legacy rotated tokens.
    // Earlier server behavior revoked refresh tokens on every refresh. Some MCP
    // clients retry initialization using older persisted state, which can cause
    // persistent invalid_grant loops. We accept tokens that were revoked by that
    // legacy rotation path (revokedAt + lastUsedAt set together), then normalize
    // them into the current non-rotating refresh behavior.
    const isLegacyRotatedToken =
      Boolean(match.revokedAt) &&
      Boolean(match.lastUsedAt) &&
      match.revokedAt?.getTime() === match.lastUsedAt?.getTime();

    if (match.revokedAt && !isLegacyRotatedToken) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      });
    }

    if (!(await this.isActiveMember(match.userId, match.organizationId))) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'User is no longer a member of this organization',
      });
    }

    const scopes = this.normalizeScopes(match.scopes);
    const grant = match.grantId
      ? await this.getActiveGrant(match.grantId)
      : await this.findOrCreateGrant({
          clientId: match.clientId,
          clientName: match.clientName ?? undefined,
          userId: match.userId,
          organizationId: match.organizationId,
          scopes,
        });

    const now = new Date();
    const expiresIn = this.configService.get('MCP_OAUTH_ACCESS_TOKEN_TTL_SECONDS');
    const accessToken = `clbt_mcp_at_${randomBytes(ACCESS_TOKEN_LENGTH).toString('base64url')}`;
    const accessExpiresAt = new Date(Date.now() + expiresIn * 1000);

    await this.drizzle.db.insert(mcpOauthAccessTokens).values({
      tokenHash: this.hashSecret(accessToken),
      scopes,
      expiresAt: accessExpiresAt,
      userId: match.userId,
      organizationId: match.organizationId,
      grantId: grant.id,
    });

    await this.drizzle.db
      .update(mcpOauthRefreshTokens)
      .set({
        lastUsedAt: now,
        revokedAt: null,
        // Tie older grant-less tokens to their grant so revoking it stops them.
        grantId: grant.id,
      })
      .where(eq(mcpOauthRefreshTokens.id, match.id));

    await this.drizzle.db
      .update(mcpOauthGrants)
      .set({ lastUsedAt: now })
      .where(eq(mcpOauthGrants.id, grant.id));

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
      refreshToken: input.refreshToken,
      scope: scopes.join(' '),
    };
  }

  async authenticateAccessToken(token: string): Promise<{
    tokenId: string;
    userId: string;
    organizationId: string;
    scopes: AgentTokenScope[];
    clientId: string;
    authFlow: string;
  }> {
    const hashedToken = this.hashSecret(token);

    const [match] = await this.drizzle.db
      .update(mcpOauthAccessTokens)
      .set({ lastUsedAt: new Date() })
      .where(
        and(
          eq(mcpOauthAccessTokens.tokenHash, hashedToken),
          isNull(mcpOauthAccessTokens.revokedAt),
          gt(mcpOauthAccessTokens.expiresAt, new Date()),
        ),
      )
      .returning({
        id: mcpOauthAccessTokens.id,
        userId: mcpOauthAccessTokens.userId,
        organizationId: mcpOauthAccessTokens.organizationId,
        scopes: mcpOauthAccessTokens.scopes,
        grantId: mcpOauthAccessTokens.grantId,
      });

    if (!match) {
      throw new UnauthorizedException('Invalid access token');
    }

    const grant = await this.getActiveGrant(match.grantId);

    if (!(await this.isActiveMember(match.userId, match.organizationId))) {
      throw new UnauthorizedException('User is no longer a member of this organization');
    }

    await this.drizzle.db
      .update(mcpOauthGrants)
      .set({ lastUsedAt: new Date() })
      .where(eq(mcpOauthGrants.id, grant.id));

    return {
      tokenId: `oauth_${match.id}`,
      userId: match.userId,
      organizationId: match.organizationId,
      scopes: this.normalizeScopes(match.scopes),
      clientId: grant.clientId,
      authFlow: 'access_token',
    };
  }

  getAuthorizationServerMetadata() {
    const base = this.issuer();
    return {
      issuer: base,
      authorization_endpoint: `${base}/api/mcp/oauth/authorize`,
      token_endpoint: `${base}/api/mcp/oauth/token`,
      registration_endpoint: `${base}/api/mcp/oauth/register`,
      device_authorization_endpoint: `${base}/api/mcp/oauth/device/start`,
      grant_types_supported: [
        'authorization_code',
        'refresh_token',
        'urn:ietf:params:oauth:grant-type:device_code',
      ],
      response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [...AGENT_TOKEN_SCOPES],
    };
  }

  registerPublicClient(input: {
    clientName?: string;
    redirectUris?: string[];
    grantTypes?: string[];
    responseTypes?: string[];
    scope?: string;
    tokenEndpointAuthMethod?: string;
  }): {
    clientId: string;
    clientName: string;
    redirectUris: string[];
    grantTypes: string[];
    responseTypes: string[];
    scope: string;
    tokenEndpointAuthMethod: 'none';
    clientIdIssuedAt: number;
  } {
    const clientName =
      (input.clientName ?? 'Collabute MCP Client').trim() || 'Collabute MCP Client';
    const redirectUris = (input.redirectUris ?? []).map((uri) => this.validateClientRedirect(uri));
    const grantTypes = this.normalizeGrantTypes(input.grantTypes);
    const responseTypes = this.normalizeResponseTypes(input.responseTypes);
    const scope = this.normalizeScopesFromScopeString(input.scope).join(' ');

    if (input.tokenEndpointAuthMethod && input.tokenEndpointAuthMethod !== 'none') {
      throw new BadRequestException({
        error: 'invalid_client_metadata',
        error_description: 'Only token_endpoint_auth_method=none is supported.',
      });
    }

    return {
      clientId: `clbt_mcp_client_${randomBytes(12).toString('hex')}`,
      clientName,
      redirectUris,
      grantTypes,
      responseTypes,
      scope,
      tokenEndpointAuthMethod: 'none',
      clientIdIssuedAt: Math.floor(Date.now() / 1000),
    };
  }

  getProtectedResourceMetadata(resourcePath: string = '/api/mcp') {
    const base = this.issuer();
    const resource = resourcePath.startsWith('http') ? resourcePath : `${base}${resourcePath}`;
    return {
      resource,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      scopes_supported: [...AGENT_TOKEN_SCOPES],
    };
  }

  getBearerAuthenticateHeader(): string {
    const base = this.issuer();
    // Clients copy this into their authorize request, so it lists only the
    // default scopes; connector write scopes must be asked for by name.
    const scope = DEFAULT_AGENT_TOKEN_SCOPES.join(' ');
    return `Bearer realm="collabute-mcp", error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource", scope="${scope}"`;
  }

  validateResourceIndicator(resource: string | undefined): void {
    // RFC 8707 resource indicators identify the exact MCP endpoint a token
    // will be used against. Keep missing values temporarily compatible with
    // older MCP clients, but reject any supplied cross-resource value.
    if (!resource) return;

    let parsed: URL;
    try {
      parsed = new URL(resource);
    } catch {
      throw new BadRequestException({
        error: 'invalid_target',
        error_description: 'resource must be an absolute MCP endpoint URL',
      });
    }

    const canonicalResource = new URL(`${this.issuer()}/api/mcp`);
    const isCanonical =
      parsed.protocol.toLowerCase() === canonicalResource.protocol.toLowerCase() &&
      parsed.host.toLowerCase() === canonicalResource.host.toLowerCase() &&
      parsed.pathname === canonicalResource.pathname &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash;

    if (!isCanonical) {
      throw new BadRequestException({
        error: 'invalid_target',
        error_description: 'resource must identify this MCP endpoint',
      });
    }
  }

  validateClientRedirect(redirectUri: string): string {
    let parsed: URL;
    try {
      parsed = new URL(redirectUri);
    } catch {
      throw new BadRequestException('Invalid redirect_uri');
    }

    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }

    const isLocalHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

    if (isLocalHttp) {
      // Cursor and other MCP clients may mix localhost / 127.0.0.1 across steps.
      if (parsed.hostname === '127.0.0.1') {
        parsed.hostname = 'localhost';
      }
      return parsed.toString();
    }

    if (this.isAllowedNativeAppRedirect(parsed)) {
      return parsed.toString();
    }

    throw new BadRequestException(
      'redirect_uri must be HTTPS, localhost HTTP, or an approved native app URI scheme',
    );
  }

  private isAllowedNativeAppRedirect(parsed: URL): boolean {
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'http:' || protocol === 'https:') {
      return false;
    }

    // Explicitly disallow unsafe browser-executable / local-file schemes.
    if (protocol === 'javascript:' || protocol === 'data:' || protocol === 'file:') {
      return false;
    }

    // Require a valid custom URI scheme token.
    const scheme = protocol.slice(0, -1);
    if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) {
      return false;
    }

    // Native redirect URIs should not embed credentials or fragments.
    if (parsed.username || parsed.password || parsed.hash) {
      return false;
    }

    return true;
  }

  normalizeClientIdentifier(
    clientId?: string,
    clientName?: string,
    fallback: string = 'mcp-client',
  ): string {
    return this.normalizeClientId(clientId, clientName, fallback);
  }

  normalizeScopesFromScopeString(scope?: string): AgentTokenScope[] {
    if (!scope?.trim()) return [...DEFAULT_AGENT_TOKEN_SCOPES];

    const scopes = scope
      .split(/\s+/)
      .map((entry) => entry.trim())
      .filter(Boolean);

    return this.normalizeScopes(scopes);
  }

  async issueInternalAccessToken(input: {
    userId: string;
    organizationId: string;
    scopes: string[];
    clientId?: string;
    clientName?: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    scopes: AgentTokenScope[];
  }> {
    const scopes = this.normalizeScopes(input.scopes);
    const clientId = this.normalizeClientIdentifier(
      input.clientId,
      input.clientName,
      'collabute-internal-service',
    );
    const grant = await this.findOrCreateGrant({
      clientId,
      clientName: input.clientName ?? 'Collabute Internal Service',
      userId: input.userId,
      organizationId: input.organizationId,
      scopes,
    });
    const tokens = await this.issueTokens({
      userId: input.userId,
      organizationId: input.organizationId,
      clientId: grant.clientId,
      clientName: input.clientName ?? 'Collabute Internal Service',
      scopes,
      grantId: grant.id,
    });

    return {
      accessToken: tokens.accessToken,
      tokenType: tokens.tokenType,
      expiresIn: tokens.expiresIn,
      scopes,
    };
  }

  private async issueTokens(input: {
    userId: string;
    organizationId: string;
    clientId: string;
    clientName?: string;
    scopes: AgentTokenScope[];
    grantId: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    refreshToken: string;
  }> {
    const expiresIn = this.configService.get('MCP_OAUTH_ACCESS_TOKEN_TTL_SECONDS');
    const refreshTtlDays = this.configService.get('MCP_OAUTH_REFRESH_TOKEN_TTL_DAYS');

    const accessToken = `clbt_mcp_at_${randomBytes(ACCESS_TOKEN_LENGTH).toString('base64url')}`;
    const refreshToken = `clbt_mcp_rt_${randomBytes(REFRESH_TOKEN_LENGTH).toString('base64url')}`;

    const accessExpiresAt = new Date(Date.now() + expiresIn * 1000);
    const refreshExpiresAt = new Date(Date.now() + refreshTtlDays * 24 * 60 * 60 * 1000);

    await this.drizzle.db.insert(mcpOauthAccessTokens).values({
      tokenHash: this.hashSecret(accessToken),
      scopes: input.scopes,
      expiresAt: accessExpiresAt,
      userId: input.userId,
      organizationId: input.organizationId,
      grantId: input.grantId,
    });

    await this.drizzle.db.insert(mcpOauthRefreshTokens).values({
      tokenHash: this.hashSecret(refreshToken),
      clientId: input.clientId,
      clientName: input.clientName ?? null,
      scopes: input.scopes,
      expiresAt: refreshExpiresAt,
      userId: input.userId,
      organizationId: input.organizationId,
      grantId: input.grantId,
    });

    await this.drizzle.db
      .update(mcpOauthGrants)
      .set({ lastUsedAt: new Date() })
      .where(eq(mcpOauthGrants.id, input.grantId));

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
      refreshToken,
    };
  }

  private async findOrCreateGrant(input: {
    clientId: string;
    clientName?: string;
    userId: string;
    organizationId: string;
    scopes: AgentTokenScope[];
  }): Promise<{ id: string; clientId: string }> {
    const scopeKey = this.scopeKey(input.scopes);

    const existing = await this.drizzle.db
      .select({
        id: mcpOauthGrants.id,
        scopes: mcpOauthGrants.scopes,
        clientId: mcpOauthGrants.clientId,
      })
      .from(mcpOauthGrants)
      .where(
        and(
          eq(mcpOauthGrants.userId, input.userId),
          eq(mcpOauthGrants.organizationId, input.organizationId),
          eq(mcpOauthGrants.clientId, input.clientId),
          isNull(mcpOauthGrants.revokedAt),
        ),
      )
      .orderBy(desc(mcpOauthGrants.grantedAt))
      .limit(10);

    const reused = existing.find(
      (row) => this.scopeKey(this.normalizeScopes(row.scopes)) === scopeKey,
    );
    if (reused) {
      return { id: reused.id, clientId: reused.clientId };
    }

    const [created] = await this.drizzle.db
      .insert(mcpOauthGrants)
      .values({
        clientId: input.clientId,
        clientName: input.clientName ?? null,
        scopes: input.scopes,
        organizationId: input.organizationId,
        userId: input.userId,
      })
      .returning({ id: mcpOauthGrants.id, clientId: mcpOauthGrants.clientId });

    if (!created) {
      throw new BadRequestException('Failed to create OAuth grant');
    }

    return created;
  }

  private async getActiveGrant(grantId: string): Promise<{
    id: string;
    clientId: string;
  }> {
    const [grant] = await this.drizzle.db
      .select({ id: mcpOauthGrants.id, clientId: mcpOauthGrants.clientId })
      .from(mcpOauthGrants)
      .where(and(eq(mcpOauthGrants.id, grantId), isNull(mcpOauthGrants.revokedAt)))
      .limit(1);

    if (!grant) {
      throw new UnauthorizedException('OAuth grant is no longer active');
    }

    return grant;
  }

  async isActiveMember(userId: string, organizationId: string): Promise<boolean> {
    const [row] = await this.drizzle.db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
      .limit(1);
    return Boolean(row);
  }

  private verifyPkce(method: string, codeChallenge: string, verifier: string): void {
    if (method !== 'S256') {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Unsupported code challenge method',
      });
    }

    const normalizedVerifier = verifier.trim();
    if (normalizedVerifier.length < 43 || normalizedVerifier.length > 128) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'Invalid code verifier length',
      });
    }

    const digest = createHash('sha256').update(normalizedVerifier).digest('base64url');

    const a = Buffer.from(digest);
    const b = Buffer.from(codeChallenge);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new BadRequestException({
        error: 'invalid_grant',
        error_description: 'PKCE verification failed',
      });
    }
  }

  /** Validates requested scopes; an empty request gets the defaults, never connector write scopes. */
  private normalizeScopes(scopes?: string[]): AgentTokenScope[] {
    const fallback = [...DEFAULT_AGENT_TOKEN_SCOPES];
    if (!scopes || scopes.length === 0) return fallback;

    const normalized = Array.from(
      new Set(
        scopes
          .map((scope) => scope.trim())
          .filter((scope) => scope && !RETIRED_AGENT_TOKEN_SCOPES.includes(scope)),
      ),
    );
    const invalid = normalized.filter(
      (scope): scope is string => !AGENT_TOKEN_SCOPES.includes(scope as AgentTokenScope),
    );

    if (invalid.length > 0) {
      throw new BadRequestException(`Unsupported scopes: ${invalid.join(', ')}`);
    }

    return normalized as AgentTokenScope[];
  }

  private scopeKey(scopes: AgentTokenScope[]): string {
    return [...scopes].sort().join(' ');
  }

  private normalizeClientId(
    clientId: string | undefined,
    clientName: string | undefined,
    fallback: string,
  ): string {
    const direct = clientId?.trim();
    if (direct && /^[A-Za-z0-9._-]{2,80}$/.test(direct)) {
      return direct;
    }

    const fromName = (clientName ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);

    if (fromName.length >= 2) {
      return fromName;
    }

    return fallback;
  }

  private normalizeGrantTypes(grantTypes?: string[]): string[] {
    const supported = new Set([
      'authorization_code',
      'refresh_token',
      'urn:ietf:params:oauth:grant-type:device_code',
    ]);
    const defaults = ['authorization_code', 'refresh_token'];
    if (!grantTypes || grantTypes.length === 0) {
      return defaults;
    }

    const normalized = Array.from(new Set(grantTypes.map((entry) => entry.trim()).filter(Boolean)));
    const invalid = normalized.filter((entry) => !supported.has(entry));
    if (invalid.length > 0) {
      throw new BadRequestException({
        error: 'invalid_client_metadata',
        error_description: `Unsupported grant_types: ${invalid.join(', ')}`,
      });
    }

    return normalized;
  }

  private normalizeResponseTypes(responseTypes?: string[]): string[] {
    const defaults = ['code'];
    if (!responseTypes || responseTypes.length === 0) {
      return defaults;
    }

    const normalized = Array.from(
      new Set(responseTypes.map((entry) => entry.trim()).filter(Boolean)),
    );
    const invalid = normalized.filter((entry) => entry !== 'code');
    if (invalid.length > 0) {
      throw new BadRequestException({
        error: 'invalid_client_metadata',
        error_description: `Unsupported response_types: ${invalid.join(', ')}`,
      });
    }

    return normalized;
  }

  private generateUserCode(): string {
    let output = '';
    for (let i = 0; i < USER_CODE_LENGTH; i += 1) {
      output += USER_CODE_ALPHABET[Math.floor(Math.random() * USER_CODE_ALPHABET.length)];
    }
    return output;
  }

  private hashSecret(secret: string): string {
    return createHmac('sha256', this.signingSecret()).update(secret).digest('base64url');
  }

  private signingSecret(): string {
    return (
      this.configService.get('MCP_OAUTH_JWT_SECRET') ??
      this.configService.get('WORKOS_ACTIONS_SECRET')
    );
  }

  private issuer(): string {
    return this.issuerUrl;
  }

  private resolveIssuer(): string {
    const candidates: Array<string | undefined> = [
      this.configService.get('MCP_OAUTH_ISSUER'),
      this.configService.get('API_URL'),
      this.configService.get('APP_URL'),
    ];

    for (const candidate of candidates) {
      const normalized = this.normalizeIssuerCandidate(candidate);
      if (normalized) {
        return normalized;
      }
    }

    throw new Error(
      'MCP OAuth issuer could not be resolved. Set MCP_OAUTH_ISSUER, API_URL, or APP_URL.',
    );
  }

  private normalizeIssuerCandidate(candidate: string | undefined): string | null {
    if (!candidate) return null;
    const value = candidate.trim();
    if (!value) return null;

    const prefixed =
      value.startsWith('http://') || value.startsWith('https://') ? value : `https://${value}`;

    try {
      const parsed = new URL(prefixed);
      if (!parsed.hostname) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  }
}
