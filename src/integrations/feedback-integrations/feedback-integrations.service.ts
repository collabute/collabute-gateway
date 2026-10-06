import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { feedbackIntegrations } from '@/database/schema';
import { ConfigService } from '@/core/config/config.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { createId } from '@/database/schema';
import type { FeedbackProviderType } from '@/database/schema/feedback-integrations';
import type {
  IntegrationResponse,
  ProviderInfo,
  OAuthInitiateResponse,
  OAuthCallbackInput,
} from './feedback-integrations.types';
import { AVAILABLE_PROVIDERS, formatIntegrationResponse } from './feedback-integrations.types';

@Injectable()
export class FeedbackIntegrationsService {
  private readonly logger = new Logger(FeedbackIntegrationsService.name);
  private readonly pendingOAuthStates = new Map<
    string,
    { userId: string; organizationId: string; provider: string; expiresAt: number }
  >();

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  /**
   * Get list of available integration providers
   */
  getAvailableProviders(): ProviderInfo[] {
    return AVAILABLE_PROVIDERS;
  }

  /**
   * Initiate OAuth flow for a provider
   */
  initiateOAuth(
    provider: string,
    context: { userId: string; organizationId: string },
  ): OAuthInitiateResponse {
    const providerInfo = AVAILABLE_PROVIDERS.find((p) => p.id === provider);
    if (!providerInfo) {
      throw new BadRequestException(`Unknown provider: ${provider}`);
    }

    // Generate state for CSRF protection
    const state = createId();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    this.pendingOAuthStates.set(state, {
      userId: context.userId,
      organizationId: context.organizationId,
      provider,
      expiresAt,
    });

    // Build auth URL based on provider
    const authUrl = this.buildAuthUrl(provider, state);

    return { authUrl, state };
  }

  /**
   * Handle OAuth callback
   */
  async handleOAuthCallback(input: OAuthCallbackInput): Promise<IntegrationResponse> {
    const pendingAuth = this.pendingOAuthStates.get(input.state);

    if (!pendingAuth) {
      throw new BadRequestException('Invalid or expired OAuth state');
    }

    if (pendingAuth.expiresAt < Date.now()) {
      this.pendingOAuthStates.delete(input.state);
      throw new BadRequestException('OAuth state expired');
    }

    this.pendingOAuthStates.delete(input.state);

    // Exchange code for tokens
    const tokens = await this.exchangeCodeForTokens(pendingAuth.provider, input.code);

    // Create integration record
    const db = this.drizzle.db;
    const [integration] = await db
      .insert(feedbackIntegrations)
      .values({
        providerType: pendingAuth.provider as FeedbackProviderType,
        accessToken: this.tokenEncryption.encrypt(tokens.accessToken),
        refreshToken: tokens.refreshToken ? this.tokenEncryption.encrypt(tokens.refreshToken) : null,
        tokenExpiresAt: tokens.expiresAt,
        syncStatus: 'active',
        displayName: `${pendingAuth.provider} Integration`,
        organizationId: pendingAuth.organizationId,
        userId: pendingAuth.userId,
      })
      .returning();

    this.logger.log(
      `Created ${pendingAuth.provider} integration ${integration.id} for org ${pendingAuth.organizationId}`,
    );

    // TODO: Trigger initial sync via Inngest

    return formatIntegrationResponse(integration);
  }

  /**
   * List integrations for an organization
   */
  async listIntegrations(organizationId: string): Promise<IntegrationResponse[]> {
    const db = this.drizzle.db;

    const integrations = await db.query.feedbackIntegrations.findMany({
      where: eq(feedbackIntegrations.organizationId, organizationId),
    });

    return integrations.map(formatIntegrationResponse);
  }

  /**
   * Get single integration
   */
  async getIntegration(
    integrationId: string,
    organizationId: string,
  ): Promise<IntegrationResponse> {
    const db = this.drizzle.db;

    const integration = await db.query.feedbackIntegrations.findFirst({
      where: and(
        eq(feedbackIntegrations.id, integrationId),
        eq(feedbackIntegrations.organizationId, organizationId),
      ),
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    return formatIntegrationResponse(integration);
  }

  /**
   * Disconnect an integration
   */
  async disconnect(integrationId: string, organizationId: string): Promise<void> {
    const db = this.drizzle.db;

    const integration = await db.query.feedbackIntegrations.findFirst({
      where: and(
        eq(feedbackIntegrations.id, integrationId),
        eq(feedbackIntegrations.organizationId, organizationId),
      ),
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    // TODO: Revoke tokens with provider if possible
    // TODO: Remove webhooks if configured

    await db.delete(feedbackIntegrations).where(eq(feedbackIntegrations.id, integrationId));

    this.logger.log(`Disconnected integration ${integrationId}`);
  }

  /**
   * Trigger manual sync for an integration
   */
  async sync(integrationId: string, organizationId: string): Promise<IntegrationResponse> {
    const db = this.drizzle.db;

    const integration = await db.query.feedbackIntegrations.findFirst({
      where: and(
        eq(feedbackIntegrations.id, integrationId),
        eq(feedbackIntegrations.organizationId, organizationId),
      ),
    });

    if (!integration) {
      throw new NotFoundException(`Integration ${integrationId} not found`);
    }

    // TODO: Trigger sync via Inngest
    // await this.inngest.send({
    //   name: 'feedback-integration/sync',
    //   data: { integrationId, organizationId },
    // });

    this.logger.log(`Triggered sync for integration ${integrationId}`);
    return formatIntegrationResponse(integration);
  }

  /**
   * Get access token for an integration (for internal use only)
   * Used by workflows that need to make API calls
   */
  async getAccessToken(integrationId: string, organizationId: string): Promise<string | null> {
    const db = this.drizzle.db;

    const integration = await db.query.feedbackIntegrations.findFirst({
      where: and(
        eq(feedbackIntegrations.id, integrationId),
        eq(feedbackIntegrations.organizationId, organizationId),
      ),
    });

    if (!integration || !integration.accessToken) {
      return null;
    }

    return this.tokenEncryption.decryptStored(integration.accessToken);
  }

  /**
   * Update sync status
   */
  async updateSyncStatus(
    integrationId: string,
    status: 'active' | 'paused' | 'error',
    error?: string,
    itemCount?: number,
  ): Promise<void> {
    const db = this.drizzle.db;

    await db
      .update(feedbackIntegrations)
      .set({
        syncStatus: status,
        syncError: error ?? null,
        lastSyncedAt: new Date(),
        lastSyncItemCount: itemCount?.toString(),
      })
      .where(eq(feedbackIntegrations.id, integrationId));
  }

  // Private helper methods

  private buildAuthUrl(provider: string, state: string): string {
    const redirectUri = this.getRedirectUri();
    const clientId = this.getClientId(provider);

    switch (provider) {
      case 'canny':
        return `https://canny.io/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&response_type=code`;

      case 'intercom':
        return `https://app.intercom.com/oauth?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;

      case 'zendesk':
        // Zendesk requires subdomain
        return `https://{subdomain}.zendesk.com/oauth/authorizations/new?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&response_type=code&scope=read`;

      case 'github':
        return `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&scope=repo`;

      case 'typeform':
        return `https://api.typeform.com/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&scope=responses:read+forms:read`;

      default:
        throw new BadRequestException(`OAuth not configured for ${provider}`);
    }
  }

  private async exchangeCodeForTokens(
    provider: string,
    _code: string,
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }> {
    // This would make actual HTTP requests to exchange code for tokens
    // For now, return a placeholder
    this.logger.debug(`Exchanging code for ${provider} tokens`);

    // TODO: Implement actual token exchange for each provider
    return {
      accessToken: `placeholder_access_token_${provider}`,
      refreshToken: `placeholder_refresh_token_${provider}`,
    };
  }

  private getRedirectUri(): string {
    const baseUrl = this.configService.get('API_URL');
    if (!baseUrl) {
      throw new BadRequestException('API_URL not configured');
    }
    return `${baseUrl}/api/feedback-integrations/callback`;
  }

  private getClientId(provider: string): string {
    const key =
      `${provider.toUpperCase()}_CLIENT_ID` as keyof import('@/core/config/config.types').Config;
    const clientId = this.configService.get(key);
    if (!clientId || typeof clientId !== 'string') {
      throw new BadRequestException(`${provider} OAuth not configured`);
    }
    return clientId;
  }
}
