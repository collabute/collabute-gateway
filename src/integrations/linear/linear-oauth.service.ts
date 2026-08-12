import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';
import { eq, and } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  linearAgentInstallations,
  linearIdentities,
  linearTeams,
  linearWorkspaces,
  providerUserMappings,
  taskLinearIssues,
  taskProviderConnections,
} from '@/database/schema';
import { getTaskProviderSyncMeta } from '@/core/common/utils/task-provider-sync-meta.util';
import { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { safeOAuthErrorCode } from '@/integrations/shared/mobile-oauth-return.util';
import type {
  AgentInstallationStatus,
  LinearOAuthTokenResponse,
  LinearTeamResponse,
  LinearTeamsResponse,
  LinearViewerData,
  LinearViewerResponse,
  LinearWorkspaceStatus,
  OAuthState,
  LinearOAuthReturnTarget,
} from './linear.types';
import { LinearWorkspaceAlreadyConnectedException } from './linear-oauth.errors';

const LINEAR_OAUTH_URL = 'https://linear.app/oauth/authorize';
const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
const LINEAR_API_URL = 'https://api.linear.app/graphql';

@Injectable()
export class LinearOAuthService {
  private readonly logger = new Logger(LinearOAuthService.name);
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly hmacSecret: string;
  private readonly appUrl: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly webhookRegistration: WebhookRegistrationService,
    private readonly inngestService: InngestService,
  ) {
    this.clientId = this.configService.get('LINEAR_CLIENT_ID') ?? '';
    this.clientSecret = this.configService.get('LINEAR_CLIENT_SECRET') ?? '';
    const key = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!key) {
      throw new Error('INTERNAL_SERVICE_KEY must be configured for Linear OAuth');
    }
    this.hmacSecret = key;
    this.appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
  }

  /**
   * Check if Linear OAuth is configured.
   */
  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  /**
   * Generate OAuth install URL for user integration.
   * Standard Linear OAuth for workspace connection.
   */
  getUserInstallUrl(
    organizationId: string,
    userId: string,
    options: { returnTo?: LinearOAuthReturnTarget } = {},
  ): string {
    const scopes = ['read', 'write'].join(',');
    const redirectUri = `${this.appUrl}/api/linear/oauth/callback`;

    const state = this.createOAuthState('user', organizationId, userId, options.returnTo);
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes,
      state: this.encodeState(state),
    });

    return `${LINEAR_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Generate OAuth install URL for agent installation.
   * Uses actor=app parameter to create an application user identity.
   */
  getAgentInstallUrl(organizationId: string, userId: string): string {
    // Agent-specific scopes
    const scopes = ['read', 'write', 'app:assignable', 'app:mentionable'].join(',');
    const redirectUri = `${this.appUrl}/api/linear/oauth/callback`;

    const state = this.createOAuthState('agent', organizationId, userId);
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes,
      state: this.encodeState(state),
      actor: 'app', // This makes it an agent installation
    });

    return `${LINEAR_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Handle unified OAuth callback for both user and agent flows.
   * Routes to appropriate handler based on state.type.
   */
  async handleCallback(
    code: string,
    stateParam: string,
  ): Promise<{
    type: 'user' | 'agent';
    organizationId: string;
    success: boolean;
    returnTo?: LinearOAuthReturnTarget;
  }> {
    const state = this.parseOAuthState(stateParam);
    const redirectUri = `${this.appUrl}/api/linear/oauth/callback`;

    // Exchange code for token
    const tokenData = await this.exchangeCodeForToken(code, redirectUri);

    // Get viewer info
    const viewer = await this.getViewerInfo(tokenData.access_token);

    // Route to appropriate handler based on flow type
    if (state.type === 'agent') {
      await this.handleAgentCallback(state, tokenData, viewer);
    } else {
      await this.handleUserCallback(state, tokenData, viewer);
    }

    return {
      type: state.type,
      organizationId: state.organizationId,
      success: true,
      returnTo: state.returnTo,
    };
  }

  resolveCallbackRedirect(
    provider: string,
    status: 'success' | 'error',
    error?: string,
    stateParam?: string,
  ): string {
    const returnTo = stateParam ? this.peekReturnTo(stateParam) : undefined;
    const params = new URLSearchParams({ provider, status });
    if (error) params.set('error', error);

    if (returnTo === 'mobile') {
      return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
    }

    if (returnTo === 'web') {
      if (error) params.set('error', safeOAuthErrorCode(error));
      return `${this.frontendUrl}/app/integrations?${params.toString()}`;
    }

    if (returnTo === 'desktop') {
      if (error) params.set('error', safeOAuthErrorCode(error));
      params.set('integration', 'linear');
      return `collabute://open?${params.toString()}`;
    }

    return `${this.appUrl}/auth/oauth/complete?${params.toString()}`;
  }

  /**
   * Handle user OAuth callback - stores token in linear_workspaces.
   */
  private async handleUserCallback(
    state: OAuthState,
    tokenData: LinearOAuthTokenResponse,
    viewer: LinearViewerData,
  ): Promise<void> {
    const linearOrg = viewer.organization;

    // Linear OAuth tokens are long-lived (no expires_in in response).
    // Default to 10 years if no expiry is provided.
    const tokenExpiresAt = tokenData.expires_in
      ? new Date(Date.now() + tokenData.expires_in * 1000)
      : new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);

    // Encrypt tokens for storage
    const encryptedToken = this.tokenEncryption.encrypt(tokenData.access_token);
    const encryptedRefreshToken = tokenData.refresh_token
      ? this.tokenEncryption.encrypt(tokenData.refresh_token)
      : null;

    let connectionId = '';
    this.logger.log(
      `Linear user OAuth callback start for org ${state.organizationId} (linearOrg=${linearOrg.id})`,
    );

    try {
      await this.drizzle.db.transaction(async (tx) => {
        // Check if Linear org is already connected to another organization.
        const [existingWorkspace] = await tx
          .select()
          .from(linearWorkspaces)
          .where(eq(linearWorkspaces.linearOrganizationId, linearOrg.id))
          .limit(1);

        if (existingWorkspace && existingWorkspace.organizationId !== state.organizationId) {
          throw new LinearWorkspaceAlreadyConnectedException();
        }

        if (existingWorkspace) {
          await tx
            .update(linearWorkspaces)
            .set({
              linearOrganizationName: linearOrg.name,
              accessToken: encryptedToken,
              ...(encryptedRefreshToken ? { refreshToken: encryptedRefreshToken } : {}),
              tokenExpiresAt,
            })
            .where(eq(linearWorkspaces.linearOrganizationId, linearOrg.id));
        } else {
          await tx.insert(linearWorkspaces).values({
            linearOrganizationId: linearOrg.id,
            linearOrganizationName: linearOrg.name,
            accessToken: encryptedToken,
            refreshToken: encryptedRefreshToken,
            tokenExpiresAt,
            organizationId: state.organizationId,
          });
        }

        // Create/update task_provider_connections for external tasks sync.
        const [existingConnection] = await tx
          .select()
          .from(taskProviderConnections)
          .where(
            and(
              eq(taskProviderConnections.organizationId, state.organizationId),
              eq(taskProviderConnections.providerType, 'LINEAR'),
            ),
          )
          .limit(1);

        if (existingConnection) {
          connectionId = existingConnection.id;
          await tx
            .update(taskProviderConnections)
            .set({
              accessToken: encryptedToken,
              ...(encryptedRefreshToken ? { refreshToken: encryptedRefreshToken } : {}),
              tokenExpiresAt,
              providerWorkspaceId: linearOrg.id,
              providerWorkspaceName: linearOrg.name,
            })
            .where(eq(taskProviderConnections.id, existingConnection.id));
        } else {
          const [newConnection] = await tx
            .insert(taskProviderConnections)
            .values({
              providerType: 'LINEAR',
              providerWorkspaceId: linearOrg.id,
              providerWorkspaceName: linearOrg.name,
              accessToken: encryptedToken,
              refreshToken: encryptedRefreshToken,
              tokenExpiresAt,
              organizationId: state.organizationId,
              installerUserId: state.userId,
            })
            .returning();

          connectionId = newConnection.id;
        }
      });
    } catch (error) {
      this.logger.error(
        `Linear user OAuth callback failed for org ${state.organizationId} (linearOrg=${linearOrg.id}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }

    // Create user mapping if we have a userId
    if (state.userId && connectionId) {
      await this.createOrUpdateUserMapping(state.userId, connectionId, viewer);
    }

    // Register webhook for real-time task sync (non-blocking)
    await this.registerWebhookForConnection(
      tokenData.access_token,
      connectionId,
      state.organizationId,
    );

    await this.inngestService.emitExternalTaskSyncRequested({
      organizationId: state.organizationId,
      providerType: 'LINEAR',
      fullSync: true,
    });

    this.logger.log(
      `Linear workspace ${linearOrg.name} connected to org ${state.organizationId} (flow=user, connectionId=${connectionId})`,
    );
  }

  /**
   * Handle agent OAuth callback - stores token in linear_agent_installations.
   */
  private async handleAgentCallback(
    state: OAuthState,
    tokenData: LinearOAuthTokenResponse,
    viewer: LinearViewerData,
  ): Promise<void> {
    const linearOrg = viewer.organization;

    // Encrypt token for storage
    const encryptedToken = this.tokenEncryption.encrypt(tokenData.access_token);

    // Check for existing installation
    const [existing] = await this.drizzle.db
      .select()
      .from(linearAgentInstallations)
      .where(eq(linearAgentInstallations.organizationId, state.organizationId))
      .limit(1);

    if (existing) {
      // Update existing installation
      await this.drizzle.db
        .update(linearAgentInstallations)
        .set({
          linearAppUserId: viewer.id,
          linearOrganizationId: linearOrg.id,
          linearOrganizationName: linearOrg.name,
          accessToken: encryptedToken,
          isActive: true,
          installerUserId: state.userId,
        })
        .where(eq(linearAgentInstallations.id, existing.id));
    } else {
      // Create new installation
      await this.drizzle.db.insert(linearAgentInstallations).values({
        organizationId: state.organizationId,
        linearAppUserId: viewer.id,
        linearOrganizationId: linearOrg.id,
        linearOrganizationName: linearOrg.name,
        accessToken: encryptedToken,
        installerUserId: state.userId,
      });
    }

    this.logger.log(
      `Linear Agent installed for org ${state.organizationId} (Linear: ${linearOrg.name})`,
    );
  }

  /**
   * Get user workspace connection status.
   */
  async getWorkspaceStatus(organizationId: string): Promise<LinearWorkspaceStatus> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(linearWorkspaces)
      .where(eq(linearWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      return { isConnected: false };
    }

    const syncMeta = await getTaskProviderSyncMeta(this.drizzle, organizationId, 'LINEAR');

    return {
      isConnected: true,
      organizationName: workspace.linearOrganizationName ?? undefined,
      defaultTeamId: workspace.defaultTeamId ?? undefined,
      defaultTeamName: workspace.defaultTeamName ?? undefined,
      installedAt: workspace.createdAt,
      lastSyncedAt: syncMeta.lastSyncedAt,
      lastSyncError: syncMeta.lastSyncError,
    };
  }

  async listTeams(organizationId: string): Promise<LinearTeamResponse[]> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(linearWorkspaces)
      .where(eq(linearWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Linear workspace connected');
    }

    await this.refreshTeams(workspace);

    const teams = await this.drizzle.db
      .select()
      .from(linearTeams)
      .where(eq(linearTeams.workspaceId, workspace.id));

    return teams.map((team) => ({
      id: team.id,
      teamId: team.linearTeamId,
      name: team.linearTeamName,
      key: team.linearTeamKey,
    }));
  }

  async setDefaultTeam(organizationId: string, teamId: string): Promise<LinearWorkspaceStatus> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(linearWorkspaces)
      .where(eq(linearWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Linear workspace connected');
    }

    const [team] = await this.drizzle.db
      .select()
      .from(linearTeams)
      .where(and(eq(linearTeams.workspaceId, workspace.id), eq(linearTeams.linearTeamId, teamId)))
      .limit(1);

    if (!team) {
      throw new BadRequestException('Linear team not found');
    }

    await this.drizzle.db
      .update(linearWorkspaces)
      .set({
        defaultTeamId: team.linearTeamId,
        defaultTeamName: team.linearTeamName,
      })
      .where(eq(linearWorkspaces.id, workspace.id));

    await this.updateWebhookScope(organizationId, team.linearTeamId);
    return this.getWorkspaceStatus(organizationId);
  }

  /**
   * Get agent installation status.
   */
  async getAgentInstallationStatus(organizationId: string): Promise<AgentInstallationStatus> {
    const [installation] = await this.drizzle.db
      .select()
      .from(linearAgentInstallations)
      .where(eq(linearAgentInstallations.organizationId, organizationId))
      .limit(1);

    if (!installation) {
      return { installed: false };
    }

    return {
      installed: true,
      linearOrganizationName: installation.linearOrganizationName ?? undefined,
      isActive: installation.isActive,
    };
  }

  /**
   * Disconnect user workspace.
   */
  async disconnectWorkspace(organizationId: string): Promise<void> {
    const [workspace] = await this.drizzle.db
      .select()
      .from(linearWorkspaces)
      .where(eq(linearWorkspaces.organizationId, organizationId))
      .limit(1);

    if (!workspace) {
      throw new BadRequestException('No Linear workspace connected');
    }

    // Delete webhook from Linear before cleaning up local data
    await this.deleteWebhookForOrganization(organizationId);

    // Clean up cached data in task-service before deleting connections
    await this.cleanupTaskServiceData(organizationId);

    await this.drizzle.db.transaction(async (tx) => {
      await tx.delete(taskLinearIssues).where(eq(taskLinearIssues.workspaceId, workspace.id));
      await tx.delete(linearIdentities).where(eq(linearIdentities.workspaceId, workspace.id));
      await tx.delete(linearTeams).where(eq(linearTeams.workspaceId, workspace.id));
      await tx.delete(linearWorkspaces).where(eq(linearWorkspaces.id, workspace.id));
      // Also delete task_provider_connections
      await tx
        .delete(taskProviderConnections)
        .where(
          and(
            eq(taskProviderConnections.organizationId, organizationId),
            eq(taskProviderConnections.providerType, 'LINEAR'),
          ),
        );
    });

    this.logger.log(`Linear workspace disconnected from org ${organizationId}`);
  }

  /**
   * Disconnect agent installation.
   */
  async disconnectAgent(organizationId: string): Promise<void> {
    await this.drizzle.db
      .update(linearAgentInstallations)
      .set({ isActive: false })
      .where(eq(linearAgentInstallations.organizationId, organizationId));

    this.logger.log(`Linear Agent disconnected for org ${organizationId}`);
  }

  /**
   * Update webhook scope when default team changes.
   * Deletes the old webhook and creates a new one scoped to the team.
   */
  async updateWebhookScope(organizationId: string, teamId: string): Promise<void> {
    const [connection] = await this.drizzle.db
      .select()
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, organizationId),
          eq(taskProviderConnections.providerType, 'LINEAR'),
        ),
      )
      .limit(1);

    if (!connection?.accessToken) {
      this.logger.warn(
        `No Linear connection found for org ${organizationId}, skipping webhook scope update`,
      );
      return;
    }

    const decryptedToken = this.tokenEncryption.decrypt(connection.accessToken);
    const webhookUrl = `${this.appUrl}/api/webhooks/linear`;

    // Delete old webhook if exists
    if (connection.webhookId) {
      try {
        await this.webhookRegistration.deleteLinearWebhook(decryptedToken, connection.webhookId);
      } catch (error) {
        this.logger.warn(
          `Failed to delete old Linear webhook ${connection.webhookId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Create new webhook scoped to team
    try {
      const result = await this.webhookRegistration.registerLinearWebhook(decryptedToken, {
        webhookUrl,
        teamId,
        resourceTypes: ['Issue', 'Comment'],
      });

      await this.drizzle.db
        .update(taskProviderConnections)
        .set({ webhookId: result.webhookId, webhookSecret: result.secret })
        .where(eq(taskProviderConnections.id, connection.id));

      this.logger.log(`Linear webhook re-scoped to team ${teamId} for org ${organizationId}`);
    } catch (error) {
      this.logger.error(
        `Failed to register scoped Linear webhook for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // ============================================================================
  // Private Helper Methods
  // ============================================================================

  /**
   * Register a webhook after OAuth connect. Non-blocking — failure does not break OAuth.
   */
  private async registerWebhookForConnection(
    rawAccessToken: string,
    connectionId: string,
    organizationId: string,
  ): Promise<void> {
    try {
      const webhookUrl = `${this.appUrl}/api/webhooks/linear`;

      // Check for existing webhook (reconnect case) and delete it
      const [existingConnection] = await this.drizzle.db
        .select({ webhookId: taskProviderConnections.webhookId })
        .from(taskProviderConnections)
        .where(eq(taskProviderConnections.id, connectionId))
        .limit(1);

      if (existingConnection?.webhookId) {
        try {
          await this.webhookRegistration.deleteLinearWebhook(
            rawAccessToken,
            existingConnection.webhookId,
          );
        } catch (error) {
          this.logger.warn(
            `Failed to delete old Linear webhook on reconnect: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const result = await this.webhookRegistration.registerLinearWebhook(rawAccessToken, {
        webhookUrl,
        allPublicTeams: true,
        resourceTypes: ['Issue', 'Comment'],
      });

      await this.drizzle.db
        .update(taskProviderConnections)
        .set({ webhookId: result.webhookId, webhookSecret: result.secret })
        .where(eq(taskProviderConnections.id, connectionId));

      this.logger.log(`Linear webhook registered for org ${organizationId}: ${result.webhookId}`);
    } catch (error) {
      this.logger.error(
        `Failed to register Linear webhook for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.inngestService.emitWebhookRegistrationRetry({
        organizationId,
        providerType: 'LINEAR',
      });
    }
  }

  /**
   * Delete webhook from Linear on disconnect. Non-blocking — failure does not break disconnect.
   */
  private async deleteWebhookForOrganization(organizationId: string): Promise<void> {
    const [connection] = await this.drizzle.db
      .select({
        webhookId: taskProviderConnections.webhookId,
        accessToken: taskProviderConnections.accessToken,
      })
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, organizationId),
          eq(taskProviderConnections.providerType, 'LINEAR'),
        ),
      )
      .limit(1);

    if (!connection?.webhookId || !connection.accessToken) return;

    try {
      const decryptedToken = this.tokenEncryption.decrypt(connection.accessToken);
      await this.webhookRegistration.deleteLinearWebhook(decryptedToken, connection.webhookId);
      this.logger.log(
        `Linear webhook ${connection.webhookId} deleted on disconnect for org ${organizationId}`,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to delete Linear webhook on disconnect for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private createOAuthState(
    type: 'user' | 'agent',
    organizationId: string,
    userId: string,
    returnTo?: LinearOAuthReturnTarget,
  ): OAuthState {
    const nonce = randomBytes(16).toString('hex');
    const payload = `${type}:${organizationId}:${userId}:${nonce}:${returnTo ?? ''}`;
    const signature = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');

    return { type, organizationId, userId, nonce, signature, returnTo };
  }

  private encodeState(state: OAuthState): string {
    return Buffer.from(JSON.stringify(state)).toString('base64url');
  }

  private parseOAuthState(stateParam: string): OAuthState {
    try {
      const decoded = Buffer.from(stateParam, 'base64url').toString('utf-8');
      const state = JSON.parse(decoded);

      // Handle both new unified format and legacy formats
      const type = state.type ?? 'user'; // Default to 'user' for legacy states
      const { organizationId, userId, nonce, signature, returnTo } = state;

      if (!organizationId || !nonce || !signature) {
        throw new BadRequestException('Invalid OAuth state');
      }

      // Verify HMAC signature
      // Try new format first, then legacy format
      const newPayload = `${type}:${organizationId}:${userId || ''}:${nonce}:${returnTo ?? ''}`;
      const legacyPayload = `${organizationId}:${userId || ''}:${nonce}`;
      const previousPayload = `${type}:${organizationId}:${userId || ''}:${nonce}`;

      const newExpected = createHmac('sha256', this.hmacSecret).update(newPayload).digest('hex');
      const previousExpected = createHmac('sha256', this.hmacSecret)
        .update(previousPayload)
        .digest('hex');
      const legacyExpected = createHmac('sha256', this.hmacSecret)
        .update(legacyPayload)
        .digest('hex');

      const matchesCurrent = signature === newExpected;
      const matchesLegacy =
        !returnTo && (signature === previousExpected || signature === legacyExpected);
      if (!matchesCurrent && !matchesLegacy) {
        throw new BadRequestException('Invalid OAuth state signature');
      }

      return {
        type,
        organizationId,
        userId: userId || '',
        nonce,
        signature,
        returnTo:
          returnTo === 'mobile'
            ? 'mobile'
            : returnTo === 'web'
              ? 'web'
              : returnTo === 'desktop'
                ? 'desktop'
                : undefined,
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Failed to parse OAuth state');
    }
  }

  private tryParseReturnTo(stateParam: string): LinearOAuthReturnTarget | undefined {
    try {
      return this.parseOAuthState(stateParam).returnTo;
    } catch {
      return undefined;
    }
  }

  private peekReturnTo(stateParam: string): LinearOAuthReturnTarget | undefined {
    return this.tryParseReturnTo(stateParam);
  }

  private get frontendUrl(): string {
    return (
      this.configService.get('FRONTEND_URL') ??
      this.configService.get('LANDING_URL') ??
      'http://localhost:3000'
    ).replace(/\/+$/, '');
  }

  private async exchangeCodeForToken(
    code: string,
    redirectUri: string,
  ): Promise<LinearOAuthTokenResponse> {
    const tokenResponse = await fetch(LINEAR_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenResponse.ok) {
      this.logger.error({
        code: 'LINEAR_TOKEN_EXCHANGE_FAILED',
        status: tokenResponse.status,
        requestId: tokenResponse.headers.get('x-request-id') ?? null,
        route: '/oauth/token',
      });
      throw new BadRequestException('Failed to exchange code for token');
    }

    const tokenData = (await tokenResponse.json()) as LinearOAuthTokenResponse;
    if (!tokenData.access_token) {
      throw new BadRequestException('No access token received from Linear');
    }

    return tokenData;
  }

  private async getViewerInfo(accessToken: string): Promise<LinearViewerData> {
    const viewerResponse = await fetch(LINEAR_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        query: `query { viewer { id name email organization { id name urlKey } } }`,
      }),
    });

    const viewerData = (await viewerResponse.json()) as LinearViewerResponse;
    if (viewerData.errors || !viewerData.data?.viewer) {
      this.logger.error('Failed to fetch Linear viewer info', viewerData.errors);
      throw new BadRequestException('Failed to fetch Linear organization info');
    }

    return viewerData.data!.viewer;
  }

  private async refreshTeams(workspace: typeof linearWorkspaces.$inferSelect): Promise<void> {
    const accessToken = this.tokenEncryption.decrypt(workspace.accessToken);
    const teamsResponse = await fetch(LINEAR_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        query: `query { teams(first: 100) { nodes { id name key } } }`,
      }),
    });

    const teamsData = (await teamsResponse.json()) as LinearTeamsResponse;
    if (teamsData.errors || !teamsData.data?.teams?.nodes) {
      this.logger.error('Failed to fetch Linear teams', teamsData.errors);
      throw new BadRequestException('Failed to fetch Linear teams');
    }

    await this.drizzle.db.transaction(async (tx) => {
      await tx.delete(linearTeams).where(eq(linearTeams.workspaceId, workspace.id));
      if (teamsData.data!.teams!.nodes!.length === 0) {
        return;
      }

      await tx.insert(linearTeams).values(
        teamsData.data!.teams!.nodes!.map((team) => ({
          linearTeamId: team.id,
          linearTeamName: team.name,
          linearTeamKey: team.key,
          workspaceId: workspace.id,
        })),
      );
    });
  }

  private async createOrUpdateUserMapping(
    userId: string,
    connectionId: string,
    viewer: LinearViewerData,
  ): Promise<void> {
    const [existingMapping] = await this.drizzle.db
      .select()
      .from(providerUserMappings)
      .where(
        and(
          eq(providerUserMappings.userId, userId),
          eq(providerUserMappings.connectionId, connectionId),
        ),
      )
      .limit(1);

    if (existingMapping) {
      await this.drizzle.db
        .update(providerUserMappings)
        .set({
          providerUserId: viewer.id,
          providerEmail: viewer.email ?? null,
          providerDisplayName: viewer.name,
          matchConfidence: 'oauth',
        })
        .where(eq(providerUserMappings.id, existingMapping.id));
      this.logger.log(`Updated Linear user mapping for user ${userId}`);
    } else {
      await this.drizzle.db.insert(providerUserMappings).values({
        userId,
        connectionId,
        providerUserId: viewer.id,
        providerEmail: viewer.email ?? null,
        providerDisplayName: viewer.name,
        matchConfidence: 'oauth',
      });
      this.logger.log(`Created Linear user mapping for user ${userId} -> ${viewer.id}`);
    }
  }

  /**
   * Notify task-service to remove cached Linear data (external tasks, comments)
   */
  private async cleanupTaskServiceData(organizationId: string): Promise<void> {
    const taskServiceUrl = this.configService.get('TASK_SERVICE_URL') ?? 'http://localhost:3004';
    const internalKey = this.configService.get('INTERNAL_SERVICE_KEY');

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-organization-id': organizationId,
      };
      if (internalKey) {
        headers['x-internal-service-key'] = internalKey;
      }

      const response = await fetch(`${taskServiceUrl}/internal/linear/cleanup`, {
        method: 'POST',
        headers,
      });

      if (!response.ok) {
        this.logger.error(`Task-service Linear cleanup failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.error(`Failed to clean up task-service data for org ${organizationId}:`, error);
      // Don't re-throw: cleanup failure should not block disconnect
    }
  }
}
