import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { createHmac, randomBytes } from 'crypto';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  organization,
  organizationIntegrationSettings,
  user,
  vercelInstallations,
  vercelPendingLinks,
} from '@/database/schema';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { safeOAuthErrorCode } from '@/integrations/shared/mobile-oauth-return.util';
import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';
import type {
  VercelCallbackMetadata,
  VercelCallbackResult,
  VercelConnectionRecord,
  VercelConnectionStatus,
  VercelOAuthState,
  VercelOAuthTokenResponse,
  VercelPendingLinkPayload,
  VercelPendingLinkStatus,
  VercelUserInfoResponse,
} from './vercel.types';

const VERCEL_OAUTH_TOKEN_URL = 'https://api.vercel.com/v2/oauth/access_token';
const VERCEL_USER_URL = 'https://api.vercel.com/v2/user';
const VERCEL_MARKETPLACE_INSTALL_BASE_URL = 'https://vercel.com/integrations';
const INTEGRATION_TYPE = 'vercel';
const DEFAULT_PENDING_TTL_SECONDS = 10 * 60;

interface StoredVercelConfig {
  [key: string]: unknown;
  vercelAccessToken?: string;
  vercelRefreshToken?: string;
  vercelScope?: string;
  vercelTokenType?: string;
  vercelExpiresAt?: string;
  vercelAccountName?: string;
  vercelAccountEmail?: string;
}

type PendingRow = typeof vercelPendingLinks.$inferSelect;

@Injectable()
export class VercelOAuthService {
  private readonly logger = new Logger(VercelOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly hmacSecret: string;
  private readonly appUrl: string;
  private readonly redirectUri: string;
  private readonly integrationSlug: string;
  private readonly marketplaceLinkingEnabled: boolean;
  private readonly pendingLinkTtlSeconds: number;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly permissionsService: PermissionsService,
  ) {
    this.clientId = (this.configService.get('VERCEL_CLIENT_ID') ?? '').trim();
    this.clientSecret = (this.configService.get('VERCEL_CLIENT_SECRET') ?? '').trim();
    const internalServiceKey = this.configService.get('INTERNAL_SERVICE_KEY');
    if (this.clientId && this.clientSecret && !internalServiceKey) {
      throw new Error('INTERNAL_SERVICE_KEY is required when Vercel OAuth is enabled');
    }
    this.hmacSecret = internalServiceKey ?? '';
    this.appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
    this.redirectUri =
      this.configService.get('VERCEL_OAUTH_REDIRECT_URI') ??
      `${this.appUrl}/api/vercel/oauth/callback`;
    this.integrationSlug = (this.configService.get('VERCEL_INTEGRATION_SLUG') ?? '').trim();
    this.marketplaceLinkingEnabled =
      this.configService.get('VERCEL_MARKETPLACE_LINKING_ENABLED') ?? false;
    this.pendingLinkTtlSeconds = Math.max(
      60,
      this.configService.get('VERCEL_PENDING_LINK_TTL_SECONDS') ?? DEFAULT_PENDING_TTL_SECONDS,
    );
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  getMissingConfiguration(): string[] {
    const missing: string[] = [];
    if (!this.clientId) missing.push('VERCEL_CLIENT_ID');
    if (!this.clientSecret) missing.push('VERCEL_CLIENT_SECRET');
    if (this.integrationSlug.length === 0) missing.push('VERCEL_INTEGRATION_SLUG');
    return missing;
  }

  isMarketplaceLinkingEnabled(): boolean {
    return this.marketplaceLinkingEnabled;
  }

  getInstallUrl(
    organizationId: string,
    userId: string,
    options: { returnTo?: OAuthReturnTarget } = {},
  ): string {
    if (this.integrationSlug.length === 0) {
      throw new BadRequestException(
        'Vercel integration slug is not configured. Set VERCEL_INTEGRATION_SLUG to your Vercel Marketplace integration slug.',
      );
    }

    const state = this.createState(organizationId, userId, options.returnTo);
    const params = new URLSearchParams({ state });
    return `${VERCEL_MARKETPLACE_INSTALL_BASE_URL}/${encodeURIComponent(this.integrationSlug)}/new?${params.toString()}`;
  }

  async handleCallback(input: {
    code: string;
    state?: string;
    metadata: VercelCallbackMetadata;
  }): Promise<VercelCallbackResult> {
    const { code, state, metadata } = input;

    if (state) {
      const parsedState = this.parseState(state);
      await this.assertOrganizationExists(parsedState.organizationId);
      const installerUserId = await this.resolveInstallerUserId(parsedState.userId);
      const token = await this.exchangeCodeForToken(code);
      const userInfo = await this.fetchUserInfo(token.access_token);

      await this.finalizeLink({
        organizationId: parsedState.organizationId,
        installedBy: installerUserId,
        token,
        userInfo,
        metadata,
      });

      return {
        status: 'linked',
        organizationId: parsedState.organizationId,
        installedBy: installerUserId,
        redirectUrl: this.resolveSuccessRedirect(metadata.next, parsedState.returnTo),
        metadata,
      };
    }

    if (!this.marketplaceLinkingEnabled) {
      throw new BadRequestException('Missing required OAuth state');
    }

    if (metadata.configurationId) {
      const mapped = await this.findInstallationByConfigurationId(metadata.configurationId);
      if (mapped) {
        const installerUserId = await this.resolveInstallerUserId(mapped.installedBy);
        const token = await this.exchangeCodeForToken(code);
        const userInfo = await this.fetchUserInfo(token.access_token);

        await this.finalizeLink({
          organizationId: mapped.organizationId,
          installedBy: installerUserId,
          token,
          userInfo,
          metadata,
        });

        return {
          status: 'linked',
          organizationId: mapped.organizationId,
          installedBy: installerUserId,
          redirectUrl: this.resolveSuccessRedirect(metadata.next),
          metadata,
        };
      }
    }

    const pendingId = await this.createPendingLinkFromCallback(code, metadata);

    return {
      status: 'pending',
      pendingId,
      redirectUrl: this.buildPendingLinkUrl(pendingId),
      metadata,
    };
  }

  async claimPendingLink(params: {
    pendingId: string;
    actorUserId: string;
    organizationId: string;
  }): Promise<VercelPendingLinkStatus> {
    const { pendingId, actorUserId, organizationId } = params;
    const row = await this.getPendingLinkOrThrow(pendingId);
    const current = await this.expirePendingLinkIfNeeded(row);

    if (current.status === 'expired') {
      throw new BadRequestException('Pending Vercel link expired');
    }

    if (current.status === 'claimed') {
      if (current.claimedOrganizationId === organizationId) {
        return {
          status: 'claimed',
          pendingId,
          redirectUrl: this.resolveSuccessRedirect(current.nextUrl ?? undefined),
        };
      }
      throw new BadRequestException('Pending Vercel link already claimed');
    }

    const claimTime = new Date();
    const [claimedRow] = await this.drizzle.db
      .update(vercelPendingLinks)
      .set({
        status: 'claimed',
        claimedBy: actorUserId,
        claimedOrganizationId: organizationId,
        claimedAt: claimTime,
      })
      .where(and(eq(vercelPendingLinks.id, pendingId), eq(vercelPendingLinks.status, 'pending')))
      .returning();

    if (!claimedRow) {
      const latest = await this.getPendingLinkOrThrow(pendingId);
      const resolvedLatest = await this.expirePendingLinkIfNeeded(latest);

      if (
        resolvedLatest.status === 'claimed' &&
        resolvedLatest.claimedOrganizationId === organizationId
      ) {
        return {
          status: 'claimed',
          pendingId,
          redirectUrl: this.resolveSuccessRedirect(resolvedLatest.nextUrl ?? undefined),
        };
      }

      if (resolvedLatest.status === 'expired') {
        throw new BadRequestException('Pending Vercel link expired');
      }

      throw new BadRequestException('Pending Vercel link already claimed');
    }

    const payload = this.decryptPendingPayload(claimedRow.encryptedPayload);
    const mergedMetadata: VercelCallbackMetadata = {
      ...payload.metadata,
      configurationId: claimedRow.configurationId ?? payload.metadata.configurationId,
      teamId: claimedRow.teamId ?? payload.metadata.teamId,
      source: claimedRow.source ?? payload.metadata.source,
      next: claimedRow.nextUrl ?? payload.metadata.next,
    };
    const installerUserId = await this.resolveInstallerUserId(actorUserId);
    try {
      await this.finalizeLink({
        organizationId,
        installedBy: installerUserId,
        token: payload.token,
        userInfo: payload.userInfo,
        metadata: mergedMetadata,
      });
    } catch (error) {
      await this.drizzle.db
        .update(vercelPendingLinks)
        .set({
          status: 'pending',
          claimedBy: null,
          claimedOrganizationId: null,
          claimedAt: null,
        })
        .where(
          and(
            eq(vercelPendingLinks.id, pendingId),
            eq(vercelPendingLinks.status, 'claimed'),
            eq(vercelPendingLinks.claimedBy, actorUserId),
            eq(vercelPendingLinks.claimedOrganizationId, organizationId),
          ),
        );
      throw error;
    }

    return {
      status: 'claimed',
      pendingId,
      redirectUrl: this.resolveSuccessRedirect(claimedRow.nextUrl ?? payload.metadata.next),
    };
  }

  async getPendingLinkStatus(pendingId: string): Promise<VercelPendingLinkStatus> {
    const [row] = await this.drizzle.db
      .select()
      .from(vercelPendingLinks)
      .where(eq(vercelPendingLinks.id, pendingId))
      .limit(1);

    if (!row) {
      return { status: 'not_found', pendingId };
    }

    const current = await this.expirePendingLinkIfNeeded(row);
    if (current.status === 'claimed') {
      return {
        status: 'claimed',
        pendingId,
        redirectUrl: this.resolveSuccessRedirect(current.nextUrl ?? undefined),
      };
    }

    if (current.status === 'expired') {
      return { status: 'expired', pendingId };
    }

    return { status: 'pending', pendingId };
  }

  buildPendingLinkUrl(pendingId: string): string {
    return `${this.appUrl}/api/vercel/oauth/pending/${encodeURIComponent(pendingId)}`;
  }

  resolveErrorRedirect(error: string, state?: string): string {
    const returnTo = state ? this.peekReturnTo(state) : undefined;
    if (returnTo === 'mobile') {
      const params = new URLSearchParams({
        provider: 'vercel',
        status: 'error',
        error,
      });
      return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
    }

    if (returnTo === 'web') {
      const params = new URLSearchParams({
        provider: 'vercel',
        status: 'error',
        error: safeOAuthErrorCode(error),
      });
      return `${this.frontendUrl}/app/integrations?${params.toString()}`;
    }

    return `${this.appUrl}/auth/oauth/complete?provider=vercel&status=error&error=${encodeURIComponent(
      error,
    )}`;
  }

  async getStatus(organizationId: string): Promise<VercelConnectionStatus> {
    const [settings] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, organizationId),
          eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE),
        ),
      )
      .limit(1);

    if (!settings) {
      return {
        isConnected: false,
        capabilities: {
          billingRead: false,
          runtimeLogsRead: false,
          deploymentsRead: false,
        },
      };
    }

    const config = (settings.config ?? {}) as StoredVercelConfig;
    const isConnected =
      typeof config.vercelAccessToken === 'string' && config.vercelAccessToken.length > 0;

    if (!isConnected) {
      return {
        isConnected: false,
        capabilities: {
          billingRead: false,
          runtimeLogsRead: false,
          deploymentsRead: false,
        },
      };
    }

    const scopes = this.scopeToArray(config.vercelScope) ?? [];

    const defaultTeamId = await this.getDefaultTeamId(organizationId);

    return {
      isConnected: true,
      defaultTeamId,
      accountName: config.vercelAccountName,
      accountEmail: config.vercelAccountEmail,
      scope: scopes,
      capabilities: {
        billingRead: this.hasScope(scopes, [
          'billing',
          'billing.read',
          'billing:read',
          'account:read',
        ]),
        runtimeLogsRead: this.hasScope(scopes, [
          'logs',
          'log',
          'runtime',
          'runtime.read',
          'logs:read',
        ]),
        deploymentsRead: this.hasScope(scopes, [
          'deployment',
          'deployments',
          'project',
          'projects',
          'read',
        ]),
      },
      expiresAt: config.vercelExpiresAt ? new Date(config.vercelExpiresAt) : undefined,
      installedAt: settings.installedAt ?? undefined,
    };
  }

  async disconnect(organizationId: string): Promise<void> {
    const [settings] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, organizationId),
          eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE),
        ),
      )
      .limit(1);

    if (!settings) return;

    const config = { ...((settings.config ?? {}) as StoredVercelConfig) };
    delete config.vercelAccessToken;
    delete config.vercelRefreshToken;
    delete config.vercelScope;
    delete config.vercelTokenType;
    delete config.vercelExpiresAt;
    delete config.vercelAccountName;
    delete config.vercelAccountEmail;

    await this.drizzle.db
      .update(organizationIntegrationSettings)
      .set({ config })
      .where(eq(organizationIntegrationSettings.id, settings.id));
  }

  async getAccessToken(organizationId: string): Promise<string | null> {
    const [settings] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, organizationId),
          eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE),
        ),
      )
      .limit(1);

    if (!settings) return null;

    const config = (settings.config ?? {}) as StoredVercelConfig;
    if (!config.vercelAccessToken) return null;

    const expiresAt = config.vercelExpiresAt ? new Date(config.vercelExpiresAt) : null;
    const needsRefresh =
      !!expiresAt &&
      !Number.isNaN(expiresAt.getTime()) &&
      expiresAt.getTime() < Date.now() + 2 * 60 * 1000;

    if (needsRefresh && config.vercelRefreshToken) {
      const refreshed = await this.refreshToken(settings.id, config, settings.installedBy);
      if (refreshed) return refreshed;
    }

    try {
      return this.tokenEncryption.decrypt(config.vercelAccessToken);
    } catch (error) {
      this.logger.error(
        `Failed to decrypt Vercel token for org ${organizationId}: ${String(error)}`,
      );
      return null;
    }
  }

  async listConnectedOrganizations(): Promise<VercelConnectionRecord[]> {
    const settings = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE));

    return settings
      .map((row) => {
        const config = (row.config ?? {}) as StoredVercelConfig;
        const hasToken =
          typeof config.vercelAccessToken === 'string' && config.vercelAccessToken.length > 0;
        if (!hasToken) return null;
        return {
          organizationId: row.organizationId,
          installedBy: row.installedBy,
          installedAt: row.installedAt,
          accountName: config.vercelAccountName,
        } as VercelConnectionRecord;
      })
      .filter((row): row is VercelConnectionRecord => row !== null);
  }

  private resolveSuccessRedirect(next?: string, returnTo?: OAuthReturnTarget): string {
    if (returnTo === 'mobile') {
      return 'collabute-mobile://integrations/oauth-complete?provider=vercel&status=success';
    }

    if (returnTo === 'web') {
      return `${this.frontendUrl}/app/integrations?provider=vercel&status=success`;
    }

    if (next && this.isTrustedNextUrl(next)) {
      return next;
    }

    return `${this.appUrl}/auth/oauth/complete?provider=vercel&status=success`;
  }

  private isTrustedNextUrl(next: string): boolean {
    try {
      const parsed = new URL(next);
      const hostname = parsed.hostname.toLowerCase();
      const isVercelHost = hostname === 'vercel.com' || hostname.endsWith('.vercel.com');
      if (parsed.protocol === 'https:' && isVercelHost) return true;

      if (!this.configService.isProduction && parsed.protocol === 'http:') {
        return hostname === 'localhost' || hostname === '127.0.0.1';
      }
      return false;
    } catch {
      return false;
    }
  }

  private async createPendingLinkFromCallback(
    code: string,
    metadata: VercelCallbackMetadata,
  ): Promise<string> {
    const token = await this.exchangeCodeForToken(code);
    const userInfo = await this.fetchUserInfo(token.access_token);

    const payload: VercelPendingLinkPayload = {
      token,
      userInfo,
      metadata,
      createdAt: new Date().toISOString(),
    };

    const [inserted] = await this.drizzle.db
      .insert(vercelPendingLinks)
      .values({
        configurationId: metadata.configurationId,
        teamId: metadata.teamId,
        source: metadata.source ?? 'marketplace',
        nextUrl: metadata.next,
        encryptedPayload: this.tokenEncryption.encrypt(JSON.stringify(payload)),
        status: 'pending',
        expiresAt: new Date(Date.now() + this.pendingLinkTtlSeconds * 1000),
      })
      .returning({ id: vercelPendingLinks.id });

    return inserted.id;
  }

  private decryptPendingPayload(encryptedPayload: string): VercelPendingLinkPayload {
    try {
      const decrypted = this.tokenEncryption.decrypt(encryptedPayload);
      const parsed = JSON.parse(decrypted) as VercelPendingLinkPayload;

      if (!parsed?.token?.access_token) {
        throw new Error('Pending payload missing token');
      }
      return parsed;
    } catch (error) {
      this.logger.error(`Failed to decrypt Vercel pending payload: ${String(error)}`);
      throw new BadRequestException('Invalid pending link payload');
    }
  }

  private async getPendingLinkOrThrow(pendingId: string): Promise<PendingRow> {
    const [row] = await this.drizzle.db
      .select()
      .from(vercelPendingLinks)
      .where(eq(vercelPendingLinks.id, pendingId))
      .limit(1);

    if (!row) {
      throw new BadRequestException('Pending Vercel link not found');
    }

    return row;
  }

  private async expirePendingLinkIfNeeded(row: PendingRow): Promise<PendingRow> {
    if (row.status !== 'pending') {
      return row;
    }

    const isExpired = row.expiresAt.getTime() <= Date.now();
    if (!isExpired) {
      return row;
    }

    const [updated] = await this.drizzle.db
      .update(vercelPendingLinks)
      .set({ status: 'expired' })
      .where(eq(vercelPendingLinks.id, row.id))
      .returning();

    return updated ?? { ...row, status: 'expired' };
  }

  private async findInstallationByConfigurationId(configurationId: string): Promise<{
    organizationId: string;
    installedBy: string | null;
  } | null> {
    const [row] = await this.drizzle.db
      .select({
        organizationId: vercelInstallations.organizationId,
        installedBy: vercelInstallations.installedBy,
      })
      .from(vercelInstallations)
      .where(eq(vercelInstallations.configurationId, configurationId))
      .limit(1);

    if (!row) return null;
    return row;
  }

  private async finalizeLink(params: {
    organizationId: string;
    installedBy: string | null;
    token: VercelOAuthTokenResponse;
    userInfo: VercelUserInfoResponse;
    metadata: VercelCallbackMetadata;
  }): Promise<void> {
    await this.upsertConnection(
      params.organizationId,
      params.installedBy,
      params.token,
      params.userInfo,
    );
    await this.upsertInstallationMapping(
      params.organizationId,
      params.installedBy,
      params.metadata,
    );
  }

  private async upsertInstallationMapping(
    organizationId: string,
    installedBy: string | null,
    metadata: VercelCallbackMetadata,
  ): Promise<void> {
    if (!metadata.configurationId) return;

    const [existing] = await this.drizzle.db
      .select()
      .from(vercelInstallations)
      .where(eq(vercelInstallations.configurationId, metadata.configurationId))
      .limit(1);

    const nextMetadata = {
      ...(existing?.metadata ?? {}),
      ...(metadata.currentProjectId ? { currentProjectId: metadata.currentProjectId } : {}),
      ...(metadata.externalId ? { externalId: metadata.externalId } : {}),
    } as Record<string, unknown>;

    if (existing) {
      const updateValues: Partial<typeof vercelInstallations.$inferInsert> = {
        organizationId,
        teamId: metadata.teamId ?? existing.teamId,
        source: metadata.source ?? existing.source,
        metadata: nextMetadata,
        installedAt: new Date(),
      };
      if (installedBy !== null) {
        updateValues.installedBy = installedBy;
      }

      await this.drizzle.db
        .update(vercelInstallations)
        .set(updateValues)
        .where(eq(vercelInstallations.id, existing.id));
      return;
    }

    await this.drizzle.db.insert(vercelInstallations).values({
      organizationId,
      configurationId: metadata.configurationId,
      teamId: metadata.teamId,
      source: metadata.source,
      installedBy,
      installedAt: new Date(),
      metadata: nextMetadata,
    });
  }

  private createState(
    organizationId: string,
    userId: string,
    returnTo?: OAuthReturnTarget,
  ): string {
    const payload: VercelOAuthState = {
      v: 1,
      organizationId,
      userId,
      appUrl: this.appUrl,
      timestamp: Date.now(),
      nonce: randomBytes(12).toString('hex'),
      returnTo,
    };

    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', this.hmacSecret).update(encodedPayload).digest('hex');
    return `${encodedPayload}.${signature}`;
  }

  private parseState(stateParam: string): VercelOAuthState {
    const [encodedPayload, signature] = stateParam.split('.');
    if (!encodedPayload || !signature) {
      throw new BadRequestException('Invalid OAuth state');
    }

    const expected = createHmac('sha256', this.hmacSecret).update(encodedPayload).digest('hex');
    if (expected !== signature) {
      throw new BadRequestException('Invalid OAuth state signature');
    }

    let parsed: Partial<VercelOAuthState>;
    try {
      parsed = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf-8'),
      ) as Partial<VercelOAuthState>;
    } catch {
      throw new BadRequestException('Invalid OAuth state payload');
    }

    if (!parsed.organizationId || !parsed.userId || !parsed.timestamp || !parsed.nonce) {
      throw new BadRequestException('Invalid OAuth state payload');
    }

    if (parsed.appUrl) {
      const stateOrigin = this.getAppOrigin(parsed.appUrl);
      const currentOrigin = this.getAppOrigin(this.appUrl);
      if (!stateOrigin || !currentOrigin || stateOrigin !== currentOrigin) {
        throw new BadRequestException(
          'OAuth state does not match this environment. Start the Vercel connection again from this Collabute workspace.',
        );
      }
    }

    if (Date.now() - parsed.timestamp > 10 * 60 * 1000) {
      throw new BadRequestException('OAuth state expired');
    }

    return {
      ...(parsed as VercelOAuthState),
      returnTo:
        parsed.returnTo === 'mobile' ? 'mobile' : parsed.returnTo === 'web' ? 'web' : undefined,
    };
  }

  private tryParseReturnTo(stateParam: string): OAuthReturnTarget | undefined {
    try {
      return this.parseState(stateParam).returnTo;
    } catch {
      return undefined;
    }
  }

  private peekReturnTo(stateParam: string): OAuthReturnTarget | undefined {
    return this.tryParseReturnTo(stateParam);
  }

  private get frontendUrl(): string {
    return (
      this.configService.get('FRONTEND_URL') ??
      this.configService.get('LANDING_URL') ??
      'http://localhost:3000'
    ).replace(/\/+$/, '');
  }

  private async exchangeCodeForToken(code: string): Promise<VercelOAuthTokenResponse> {
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
    });

    const response = await fetch(VERCEL_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'VERCEL_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        requestId: response.headers.get('x-vercel-id') ?? null,
        route: '/v2/oauth/access_token',
      });
      throw new BadRequestException('Failed to exchange OAuth code with Vercel');
    }

    return (await response.json()) as VercelOAuthTokenResponse;
  }

  private async fetchUserInfo(accessToken: string): Promise<VercelUserInfoResponse> {
    const response = await fetch(VERCEL_USER_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      return {};
    }

    return (await response.json()) as VercelUserInfoResponse;
  }

  private async upsertConnection(
    organizationId: string,
    userId: string | null,
    token: VercelOAuthTokenResponse,
    userInfo: VercelUserInfoResponse,
  ): Promise<void> {
    const accessTokenEncrypted = this.tokenEncryption.encrypt(token.access_token);
    const refreshTokenEncrypted = token.refresh_token
      ? this.tokenEncryption.encrypt(token.refresh_token)
      : undefined;
    const expiresAt =
      typeof token.expires_in === 'number' && token.expires_in > 0
        ? new Date(Date.now() + token.expires_in * 1000).toISOString()
        : undefined;

    const [existing] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, organizationId),
          eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE),
        ),
      )
      .limit(1);

    const nextConfig: StoredVercelConfig = {
      ...(((existing?.config ?? {}) as StoredVercelConfig) || {}),
      vercelAccessToken: accessTokenEncrypted,
      ...(refreshTokenEncrypted ? { vercelRefreshToken: refreshTokenEncrypted } : {}),
      ...(token.scope ? { vercelScope: token.scope } : {}),
      ...(token.token_type ? { vercelTokenType: token.token_type } : {}),
      ...(expiresAt ? { vercelExpiresAt: expiresAt } : {}),
      ...(userInfo.user?.name || userInfo.user?.username
        ? { vercelAccountName: userInfo.user?.name ?? userInfo.user?.username }
        : {}),
      ...(userInfo.user?.email ? { vercelAccountEmail: userInfo.user?.email } : {}),
    };

    if (existing) {
      const updateValues: Partial<typeof organizationIntegrationSettings.$inferInsert> = {
        config: nextConfig,
        enabled: true,
        installedAt: new Date(),
      };
      if (userId !== null) {
        updateValues.installedBy = userId;
      }

      await this.drizzle.db
        .update(organizationIntegrationSettings)
        .set(updateValues)
        .where(eq(organizationIntegrationSettings.id, existing.id));
      return;
    }

    await this.drizzle.db.insert(organizationIntegrationSettings).values({
      organizationId,
      integrationType: INTEGRATION_TYPE,
      enabled: true,
      allowedRoles: ['admin', 'owner'],
      config: nextConfig,
      installedBy: userId,
      installedAt: new Date(),
    });
  }

  private async refreshToken(
    settingId: string,
    config: StoredVercelConfig,
    installedBy: string | null,
  ): Promise<string | null> {
    try {
      const refreshToken = this.tokenEncryption.decrypt(config.vercelRefreshToken!);
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      });

      const response = await fetch(VERCEL_OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });

      if (!response.ok) {
        this.logger.warn({
          code: 'VERCEL_TOKEN_REFRESH_FAILED',
          status: response.status,
          requestId: response.headers.get('x-vercel-id') ?? null,
          route: '/v2/oauth/access_token',
        });
        return null;
      }

      const token = (await response.json()) as VercelOAuthTokenResponse;
      const accessTokenEncrypted = this.tokenEncryption.encrypt(token.access_token);
      const refreshTokenEncrypted = token.refresh_token
        ? this.tokenEncryption.encrypt(token.refresh_token)
        : config.vercelRefreshToken;
      const expiresAt =
        typeof token.expires_in === 'number' && token.expires_in > 0
          ? new Date(Date.now() + token.expires_in * 1000).toISOString()
          : config.vercelExpiresAt;

      const nextConfig: StoredVercelConfig = {
        ...config,
        vercelAccessToken: accessTokenEncrypted,
        vercelRefreshToken: refreshTokenEncrypted,
        ...(token.scope ? { vercelScope: token.scope } : {}),
        ...(token.token_type ? { vercelTokenType: token.token_type } : {}),
        ...(expiresAt ? { vercelExpiresAt: expiresAt } : {}),
      };

      await this.drizzle.db
        .update(organizationIntegrationSettings)
        .set({ config: nextConfig })
        .where(eq(organizationIntegrationSettings.id, settingId));

      if (installedBy) {
        await this.permissionsService
          .logActivity(
            {
              userId: installedBy,
              organizationId: (await this.findOrganizationIdBySetting(settingId)) ?? '',
              role: 'owner',
            },
            {
              action: 'integration:token_refresh',
              resourceType: 'integration',
              metadata: { integrationType: INTEGRATION_TYPE },
            },
          )
          .catch(() => undefined);
      }

      return token.access_token;
    } catch (error) {
      this.logger.error(`Vercel token refresh error: ${String(error)}`);
      return null;
    }
  }

  private async findOrganizationIdBySetting(settingId: string): Promise<string | null> {
    const [row] = await this.drizzle.db
      .select({ organizationId: organizationIntegrationSettings.organizationId })
      .from(organizationIntegrationSettings)
      .where(eq(organizationIntegrationSettings.id, settingId))
      .limit(1);

    return row?.organizationId ?? null;
  }

  private scopeToArray(scope?: string): string[] | undefined {
    if (!scope) return undefined;
    const items = scope
      .split(/[\s,]+/g)
      .map((value) => value.trim())
      .filter(Boolean);
    return items.length > 0 ? items : undefined;
  }

  private hasScope(scopes: string[], requiredFragments: string[]): boolean {
    if (scopes.length === 0) return false;
    const normalized = scopes.map((value) => value.toLowerCase());
    return requiredFragments.some((fragment) =>
      normalized.some((scope) => scope.includes(fragment.toLowerCase())),
    );
  }

  private async getDefaultTeamId(organizationId: string): Promise<string | undefined> {
    const [row] = await this.drizzle.db
      .select({ teamId: vercelInstallations.teamId })
      .from(vercelInstallations)
      .where(
        and(
          eq(vercelInstallations.organizationId, organizationId),
          isNotNull(vercelInstallations.teamId),
        ),
      )
      .orderBy(desc(vercelInstallations.installedAt))
      .limit(1);

    return row?.teamId ?? undefined;
  }

  private getAppOrigin(value: string): string | null {
    try {
      return new URL(value).origin.toLowerCase();
    } catch {
      return null;
    }
  }

  private async assertOrganizationExists(organizationId: string): Promise<void> {
    const [existing] = await this.drizzle.db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    if (!existing) {
      throw new BadRequestException(
        'OAuth state does not match this environment. Start the Vercel connection again from this Collabute workspace.',
      );
    }
  }

  private async resolveInstallerUserId(userId: string | null): Promise<string | null> {
    if (!userId) return null;

    const [existing] = await this.drizzle.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (existing) {
      return existing.id;
    }

    this.logger.warn(
      `Installer user ${userId} was not found while linking Vercel integration; continuing without installed_by.`,
    );
    return null;
  }
}
