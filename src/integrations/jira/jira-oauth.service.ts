import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { eq, and } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  jiraSites,
  jiraProjects,
  providerUserMappings,
  taskProviderConnections,
} from '@/database/schema';
import { getTaskProviderSyncMeta } from '@/core/common/utils/task-provider-sync-meta.util';
import { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { safeOAuthErrorCode } from '@/integrations/shared/mobile-oauth-return.util';
import type { OAuthReturnTarget } from '@/integrations/shared/oauth-state.util';
import type {
  JiraCloudResource,
  JiraOAuthState,
  JiraOAuthTokenResponse,
  JiraProjectSearchResponse,
  JiraProjectResponse,
  JiraWorkspaceStatus,
} from './jira.types';

const JIRA_AUTH_URL = 'https://auth.atlassian.com/authorize';
const JIRA_TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
const JIRA_RESOURCES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';

@Injectable()
export class JiraOAuthService {
  private readonly logger = new Logger(JiraOAuthService.name);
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
    this.clientId = this.configService.get('JIRA_CLIENT_ID') ?? '';
    this.clientSecret = this.configService.get('JIRA_CLIENT_SECRET') ?? '';
    const key = this.configService.get('INTERNAL_SERVICE_KEY');
    if (!key) {
      throw new Error('INTERNAL_SERVICE_KEY must be configured for Jira OAuth');
    }
    this.hmacSecret = key;
    this.appUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  getInstallUrl(
    organizationId: string,
    userId: string,
    options: { returnTo?: OAuthReturnTarget } = {},
  ): string {
    const redirectUri = `${this.appUrl}/api/jira/oauth/callback`;
    const state = this.createOAuthState(organizationId, userId, options.returnTo);

    const params = new URLSearchParams({
      audience: 'api.atlassian.com',
      client_id: this.clientId,
      scope: 'read:jira-work write:jira-work read:jira-user offline_access',
      redirect_uri: redirectUri,
      state: this.encodeState(state),
      response_type: 'code',
      prompt: 'consent',
    });

    return `${JIRA_AUTH_URL}?${params.toString()}`;
  }

  async handleCallback(
    code: string,
    stateParam: string,
  ): Promise<{
    organizationId: string;
    success: boolean;
    returnTo?: OAuthReturnTarget;
  }> {
    const state = this.parseOAuthState(stateParam);
    const redirectUri = `${this.appUrl}/api/jira/oauth/callback`;

    // Exchange code for token
    const tokenData = await this.exchangeCodeForToken(code, redirectUri);

    // Get accessible resources (Jira Cloud sites)
    const resources = await this.getAccessibleResources(tokenData.access_token);

    if (resources.length === 0) {
      throw new BadRequestException(
        'No Jira Cloud sites found. Ensure you granted access to at least one site.',
      );
    }

    // Use the first accessible resource (most common case: single Jira site)
    const site = resources[0];

    // Encrypt tokens
    const encryptedAccessToken = this.tokenEncryption.encrypt(tokenData.access_token);
    const encryptedRefreshToken = tokenData.refresh_token
      ? this.tokenEncryption.encrypt(tokenData.refresh_token)
      : null;
    const tokenExpiresAt = new Date(Date.now() + tokenData.expires_in * 1000);

    let connectionId = '';

    await this.drizzle.db.transaction(async (tx) => {
      // Create or update jira_sites
      const [existingSite] = await tx
        .select()
        .from(jiraSites)
        .where(eq(jiraSites.organizationId, state.organizationId))
        .limit(1);

      if (existingSite) {
        await tx
          .update(jiraSites)
          .set({
            jiraCloudId: site.id,
            jiraSiteUrl: site.url,
            jiraSiteName: site.name,
          })
          .where(eq(jiraSites.id, existingSite.id));
      } else {
        await tx.insert(jiraSites).values({
          jiraCloudId: site.id,
          jiraSiteUrl: site.url,
          jiraSiteName: site.name,
          organizationId: state.organizationId,
          installerUserId: state.userId,
        });
      }

      // Create or update task_provider_connections
      const [existingConnection] = await tx
        .select()
        .from(taskProviderConnections)
        .where(
          and(
            eq(taskProviderConnections.organizationId, state.organizationId),
            eq(taskProviderConnections.providerType, 'JIRA'),
          ),
        )
        .limit(1);

      if (existingConnection) {
        connectionId = existingConnection.id;
        await tx
          .update(taskProviderConnections)
          .set({
            accessToken: encryptedAccessToken,
            ...(encryptedRefreshToken ? { refreshToken: encryptedRefreshToken } : {}),
            tokenExpiresAt,
            providerWorkspaceId: site.id, // cloudId
            providerWorkspaceName: site.name,
          })
          .where(eq(taskProviderConnections.id, existingConnection.id));
      } else {
        const [newConnection] = await tx
          .insert(taskProviderConnections)
          .values({
            providerType: 'JIRA',
            providerWorkspaceId: site.id, // cloudId
            providerWorkspaceName: site.name,
            accessToken: encryptedAccessToken,
            refreshToken: encryptedRefreshToken,
            tokenExpiresAt,
            organizationId: state.organizationId,
            installerUserId: state.userId,
          })
          .returning();

        connectionId = newConnection.id;
      }
    });

    // Register webhook for real-time task sync (non-blocking)
    await this.registerWebhookForConnection(
      tokenData.access_token,
      connectionId,
      site.id,
      state.organizationId,
    );

    await this.inngestService.emitExternalTaskSyncRequested({
      organizationId: state.organizationId,
      providerType: 'JIRA',
      fullSync: true,
    });

    this.logger.log(`Jira site "${site.name}" connected to org ${state.organizationId}`);

    return { organizationId: state.organizationId, success: true, returnTo: state.returnTo };
  }

  resolveCallbackRedirect(
    status: 'success' | 'error',
    error?: string,
    stateParam?: string,
  ): string {
    const returnTo = stateParam ? this.peekReturnTo(stateParam) : undefined;
    const params = new URLSearchParams({ provider: 'jira', status });
    if (error) params.set('error', error);

    if (returnTo === 'mobile') {
      return `collabute-mobile://integrations/oauth-complete?${params.toString()}`;
    }

    if (returnTo === 'web') {
      if (error) params.set('error', safeOAuthErrorCode(error));
      return `${this.frontendUrl}/app/integrations?${params.toString()}`;
    }

    return `${this.appUrl}/auth/oauth/complete?${params.toString()}`;
  }

  async getWorkspaceStatus(organizationId: string): Promise<JiraWorkspaceStatus> {
    const [site] = await this.drizzle.db
      .select()
      .from(jiraSites)
      .where(eq(jiraSites.organizationId, organizationId))
      .limit(1);

    if (!site) {
      return { isConnected: false };
    }

    const syncMeta = await getTaskProviderSyncMeta(this.drizzle, organizationId, 'JIRA');

    return {
      isConnected: true,
      cloudId: site.jiraCloudId,
      siteUrl: site.jiraSiteUrl ?? undefined,
      siteName: site.jiraSiteName ?? undefined,
      defaultProjectId: site.defaultProjectId ?? undefined,
      defaultProjectName: site.defaultProjectName ?? undefined,
      installedAt: site.createdAt,
      lastSyncedAt: syncMeta.lastSyncedAt,
      lastSyncError: syncMeta.lastSyncError,
    };
  }

  async listProjects(organizationId: string): Promise<JiraProjectResponse[]> {
    const [site] = await this.drizzle.db
      .select()
      .from(jiraSites)
      .where(eq(jiraSites.organizationId, organizationId))
      .limit(1);

    if (!site) {
      throw new BadRequestException('No Jira site connected');
    }

    await this.refreshProjects(site);

    const projects = await this.drizzle.db
      .select()
      .from(jiraProjects)
      .where(eq(jiraProjects.siteId, site.id));

    return projects.map((project) => ({
      id: project.id,
      projectId: project.jiraProjectId,
      name: project.jiraProjectName,
      key: project.jiraProjectKey,
    }));
  }

  async setDefaultProject(organizationId: string, projectId: string): Promise<JiraWorkspaceStatus> {
    const [site] = await this.drizzle.db
      .select()
      .from(jiraSites)
      .where(eq(jiraSites.organizationId, organizationId))
      .limit(1);

    if (!site) {
      throw new BadRequestException('No Jira site connected');
    }

    const [project] = await this.drizzle.db
      .select()
      .from(jiraProjects)
      .where(and(eq(jiraProjects.siteId, site.id), eq(jiraProjects.jiraProjectId, projectId)))
      .limit(1);

    if (!project) {
      throw new BadRequestException('Jira project not found');
    }

    await this.drizzle.db
      .update(jiraSites)
      .set({
        defaultProjectId: project.jiraProjectId,
        defaultProjectName: project.jiraProjectName,
      })
      .where(eq(jiraSites.id, site.id));

    await this.updateWebhookScope(organizationId, project.jiraProjectKey);
    return this.getWorkspaceStatus(organizationId);
  }

  async disconnectWorkspace(organizationId: string): Promise<void> {
    const [site] = await this.drizzle.db
      .select()
      .from(jiraSites)
      .where(eq(jiraSites.organizationId, organizationId))
      .limit(1);

    if (!site) {
      throw new BadRequestException('No Jira site connected');
    }

    // Delete webhook from Jira before cleaning up local data
    await this.deleteWebhookForOrganization(organizationId);

    // Clean up task-service cached data
    await this.cleanupTaskServiceData(organizationId);

    await this.drizzle.db.transaction(async (tx) => {
      // Delete jira projects (must come before sites due to FK reference)
      if (site) {
        await tx.delete(jiraProjects).where(eq(jiraProjects.siteId, site.id));
      }

      // Delete provider user mappings for the Jira connection
      const [connection] = await tx
        .select({ id: taskProviderConnections.id })
        .from(taskProviderConnections)
        .where(
          and(
            eq(taskProviderConnections.organizationId, organizationId),
            eq(taskProviderConnections.providerType, 'JIRA'),
          ),
        )
        .limit(1);

      if (connection) {
        await tx
          .delete(providerUserMappings)
          .where(eq(providerUserMappings.connectionId, connection.id));
      }

      // Delete jira sites
      await tx.delete(jiraSites).where(eq(jiraSites.organizationId, organizationId));

      // Delete task provider connections
      await tx
        .delete(taskProviderConnections)
        .where(
          and(
            eq(taskProviderConnections.organizationId, organizationId),
            eq(taskProviderConnections.providerType, 'JIRA'),
          ),
        );
    });

    this.logger.log(`Jira site disconnected from org ${organizationId}`);
  }

  /**
   * Update webhook scope when default project changes.
   * Deletes the old webhook and creates a new one scoped to the project.
   */
  async updateWebhookScope(organizationId: string, projectKey: string): Promise<void> {
    const [connection] = await this.drizzle.db
      .select()
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, organizationId),
          eq(taskProviderConnections.providerType, 'JIRA'),
        ),
      )
      .limit(1);

    if (!connection?.accessToken || !connection.providerWorkspaceId) {
      this.logger.warn(
        `No Jira connection found for org ${organizationId}, skipping webhook scope update`,
      );
      return;
    }

    const decryptedToken = this.tokenEncryption.decrypt(connection.accessToken);
    const cloudId = connection.providerWorkspaceId;
    const webhookUrl = `${this.appUrl}/api/webhooks/jira`;

    // Delete old webhook if exists
    if (connection.webhookId) {
      try {
        await this.webhookRegistration.deleteJiraWebhook(
          decryptedToken,
          cloudId,
          connection.webhookId,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to delete old Jira webhook ${connection.webhookId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Validate project key to prevent JQL injection
    if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) {
      throw new BadRequestException('Invalid Jira project key format');
    }

    // Create new webhook scoped to project
    try {
      const result = await this.webhookRegistration.registerJiraWebhook(decryptedToken, cloudId, {
        webhookUrl,
        jqlFilter: `project = ${projectKey}`,
        events: JiraOAuthService.WEBHOOK_EVENTS,
      });

      await this.drizzle.db
        .update(taskProviderConnections)
        .set({
          webhookId: String(result.webhookId),
          webhookSecret: null, // Dynamic webhooks (REST API) don't use HMAC signing
        })
        .where(eq(taskProviderConnections.id, connection.id));

      this.logger.log(`Jira webhook re-scoped to project ${projectKey} for org ${organizationId}`);
    } catch (error) {
      this.logger.error(
        `Failed to register scoped Jira webhook for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // ============================================================================
  // Private Helpers
  // ============================================================================

  private static readonly WEBHOOK_EVENTS = [
    'jira:issue_created',
    'jira:issue_updated',
    'jira:issue_deleted',
    'comment_created',
    'comment_updated',
    'comment_deleted',
  ];

  /**
   * Register a webhook after OAuth connect. Non-blocking — failure does not break OAuth.
   */
  private async registerWebhookForConnection(
    rawAccessToken: string,
    connectionId: string,
    cloudId: string,
    organizationId: string,
  ): Promise<void> {
    try {
      const webhookUrl = `${this.appUrl}/api/webhooks/jira`;

      // Check for existing webhook (reconnect case) and delete it
      const [existingConnection] = await this.drizzle.db
        .select({ webhookId: taskProviderConnections.webhookId })
        .from(taskProviderConnections)
        .where(eq(taskProviderConnections.id, connectionId))
        .limit(1);

      if (existingConnection?.webhookId) {
        try {
          await this.webhookRegistration.deleteJiraWebhook(
            rawAccessToken,
            cloudId,
            existingConnection.webhookId,
          );
        } catch (error) {
          this.logger.warn(
            `Failed to delete old Jira webhook on reconnect: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const result = await this.webhookRegistration.registerJiraWebhook(rawAccessToken, cloudId, {
        webhookUrl,
        jqlFilter: 'project IS NOT EMPTY',
        events: JiraOAuthService.WEBHOOK_EVENTS,
      });

      await this.drizzle.db
        .update(taskProviderConnections)
        .set({
          webhookId: String(result.webhookId),
          webhookSecret: null, // Dynamic webhooks (REST API) don't use HMAC signing
        })
        .where(eq(taskProviderConnections.id, connectionId));

      this.logger.log(`Jira webhook registered for org ${organizationId}: ${result.webhookId}`);
    } catch (error) {
      this.logger.error(
        `Failed to register Jira webhook for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.inngestService.emitWebhookRegistrationRetry({
        organizationId,
        providerType: 'JIRA',
      });
    }
  }

  /**
   * Delete webhook from Jira on disconnect. Non-blocking — failure does not break disconnect.
   */
  private async deleteWebhookForOrganization(organizationId: string): Promise<void> {
    const [connection] = await this.drizzle.db
      .select({
        webhookId: taskProviderConnections.webhookId,
        accessToken: taskProviderConnections.accessToken,
        providerWorkspaceId: taskProviderConnections.providerWorkspaceId,
      })
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, organizationId),
          eq(taskProviderConnections.providerType, 'JIRA'),
        ),
      )
      .limit(1);

    if (!connection?.webhookId || !connection.accessToken || !connection.providerWorkspaceId)
      return;

    try {
      const decryptedToken = this.tokenEncryption.decrypt(connection.accessToken);
      await this.webhookRegistration.deleteJiraWebhook(
        decryptedToken,
        connection.providerWorkspaceId,
        connection.webhookId,
      );
      this.logger.log(
        `Jira webhook ${connection.webhookId} deleted on disconnect for org ${organizationId}`,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to delete Jira webhook on disconnect for org ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private createOAuthState(
    organizationId: string,
    userId: string,
    returnTo?: OAuthReturnTarget,
  ): JiraOAuthState {
    const nonce = randomBytes(16).toString('hex');
    const payload = `jira:${organizationId}:${userId}:${nonce}:${returnTo ?? ''}`;
    const signature = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');

    return { organizationId, userId, nonce, signature, returnTo };
  }

  private encodeState(state: JiraOAuthState): string {
    return Buffer.from(JSON.stringify(state)).toString('base64url');
  }

  private parseOAuthState(stateParam: string): JiraOAuthState {
    try {
      const decoded = Buffer.from(stateParam, 'base64url').toString('utf-8');
      const state = JSON.parse(decoded) as JiraOAuthState;

      if (!state.organizationId || !state.nonce || !state.signature) {
        throw new BadRequestException('Invalid Jira OAuth state');
      }

      const payload = `jira:${state.organizationId}:${state.userId || ''}:${state.nonce}:${state.returnTo ?? ''}`;
      const previousPayload = `jira:${state.organizationId}:${state.userId || ''}:${state.nonce}`;
      const expected = createHmac('sha256', this.hmacSecret).update(payload).digest('hex');
      const previousExpected = createHmac('sha256', this.hmacSecret)
        .update(previousPayload)
        .digest('hex');

      const sigBuffer = Buffer.from(state.signature, 'hex');
      const expectedBuffer = Buffer.from(expected, 'hex');
      const previousExpectedBuffer = Buffer.from(previousExpected, 'hex');
      const matchesCurrent =
        sigBuffer.length === expectedBuffer.length && timingSafeEqual(sigBuffer, expectedBuffer);
      const matchesPrevious =
        !state.returnTo &&
        sigBuffer.length === previousExpectedBuffer.length &&
        timingSafeEqual(sigBuffer, previousExpectedBuffer);
      if (!matchesCurrent && !matchesPrevious) {
        throw new BadRequestException('Invalid Jira OAuth state signature');
      }

      return {
        ...state,
        returnTo:
          state.returnTo === 'mobile' ? 'mobile' : state.returnTo === 'web' ? 'web' : undefined,
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Failed to parse Jira OAuth state');
    }
  }

  private tryParseReturnTo(stateParam: string): OAuthReturnTarget | undefined {
    try {
      return this.parseOAuthState(stateParam).returnTo;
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

  private async exchangeCodeForToken(
    code: string,
    redirectUri: string,
  ): Promise<JiraOAuthTokenResponse> {
    const response = await fetch(JIRA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      this.logger.error({
        code: 'JIRA_TOKEN_EXCHANGE_FAILED',
        status: response.status,
        requestId: response.headers.get('x-request-id') ?? null,
        route: '/oauth/token',
      });
      throw new BadRequestException('Failed to exchange code for Jira token');
    }

    const tokenData = (await response.json()) as JiraOAuthTokenResponse;
    if (!tokenData.access_token) {
      throw new BadRequestException('No access token received from Jira');
    }

    return tokenData;
  }

  private async refreshProjects(site: typeof jiraSites.$inferSelect): Promise<void> {
    const [connection] = await this.drizzle.db
      .select()
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, site.organizationId),
          eq(taskProviderConnections.providerType, 'JIRA'),
        ),
      )
      .limit(1);

    if (!connection?.accessToken) {
      throw new BadRequestException('No Jira access token found');
    }

    const accessToken = this.tokenEncryption.decrypt(connection.accessToken);
    const response = await fetch(
      `https://api.atlassian.com/ex/jira/${encodeURIComponent(site.jiraCloudId)}/rest/api/3/project/search?maxResults=100`,
      {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      },
    );

    if (!response.ok) {
      const text = await response.text();
      this.logger.error(`Failed to fetch Jira projects: ${text}`);
      throw new BadRequestException('Failed to fetch Jira projects');
    }

    const data = (await response.json()) as JiraProjectSearchResponse;
    if (data.errorMessages?.length) {
      this.logger.error(`Failed to fetch Jira projects: ${data.errorMessages.join(', ')}`);
      throw new BadRequestException('Failed to fetch Jira projects');
    }

    const projects = data.values ?? [];
    await this.drizzle.db.transaction(async (tx) => {
      await tx.delete(jiraProjects).where(eq(jiraProjects.siteId, site.id));
      if (projects.length === 0) {
        return;
      }

      await tx.insert(jiraProjects).values(
        projects.map((project) => ({
          jiraProjectId: project.id,
          jiraProjectName: project.name,
          jiraProjectKey: project.key,
          siteId: site.id,
        })),
      );
    });
  }

  private async getAccessibleResources(accessToken: string): Promise<JiraCloudResource[]> {
    const response = await fetch(JIRA_RESOURCES_URL, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      this.logger.error({
        code: 'JIRA_RESOURCES_FETCH_FAILED',
        status: response.status,
        requestId: response.headers.get('x-request-id') ?? null,
        route: '/oauth/token/accessible-resources',
      });
      throw new BadRequestException('Failed to fetch Jira Cloud sites');
    }

    return (await response.json()) as JiraCloudResource[];
  }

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

      const response = await fetch(`${taskServiceUrl}/internal/jira/cleanup`, {
        method: 'POST',
        headers,
      });

      if (!response.ok) {
        this.logger.error(`Task-service Jira cleanup failed: ${response.status}`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to clean up Jira task-service data for org ${organizationId}:`,
        error,
      );
      // Don't re-throw: cleanup failure should not block disconnect
    }
  }
}
