import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { createHash, randomBytes } from 'crypto';
import { ConfigService } from '@/core/config/config.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import { organizationIntegrationSettings, posthogMcpOAuthStates } from '@/database/schema';
import {
  mobileOAuthCompletionUri,
  safeOAuthErrorCode,
} from '@/integrations/shared/mobile-oauth-return.util';
import {
  generateBoundOAuthState,
  hashOAuthSecret,
  returnTargetFromValidatedOAuthState,
  type OAuthReturnTarget,
} from '@/integrations/shared/oauth-state.util';
import type { PosthogMcpConfig, PosthogMcpStatus, PosthogProjectOption } from './posthog-mcp.types';

const INTEGRATION_TYPE = 'posthog';
const RECONNECT_MESSAGE = 'Reconnect PostHog to restore access';
const DESKTOP_RETURN_MARKER = '.desktop';
type PosthogOAuthReturnTarget = OAuthReturnTarget | 'desktop';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MCP_PROTOCOL_VERSION = '2025-06-18';
const SENSITIVE_KEY_PATTERN = /(token|secret|password|authorization|cookie|api[_-]?key|refresh)/i;

const MODEL_EXPOSED_UPSTREAM_TOOLS = new Set([
  'project-get',
  'dashboards-get-all',
  'dashboard-get',
  'insights-list',
  'insight-get',
  'query-generate-hogql-from-question',
  'query-validate',
  'query-run',
  'error-tracking-issues-list',
  'error-tracking-issues-retrieve',
  'web-analytics-weekly-digest',
  'get-llm-total-costs-for-project',
  'docs-search',
]);

const INTERNAL_DISCOVERY_TOOLS = new Set(['organizations-list', 'projects-get']);
const REQUIRED_OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'user:read',
  'organization:read',
  'project:read',
  'dashboard:read',
  'insight:read',
  'query:read',
  'error_tracking:read',
  'llm_analytics:read',
  'web_analytics:read',
];

/**
 * Raised when the stored refresh token can no longer be redeemed. The MCP
 * layer turns this into a reconnect prompt rather than leaking the upstream
 * OAuth error body to the tool caller.
 */
export class PosthogReconnectRequiredError extends Error {
  constructor(message: string = RECONNECT_MESSAGE) {
    super(message);
    this.name = 'PosthogReconnectRequiredError';
  }
}

/** Carries the upstream HTTP status so callers can branch on it. */
class PosthogOAuthHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`${status} ${body}`);
    this.name = 'PosthogOAuthHttpError';
  }
}

interface OAuthServerMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  userinfo_endpoint?: string;
}

interface RegisteredClient {
  client_id: string;
  client_secret?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
}

interface McpRequestOptions {
  token: string;
  projectId?: string | null;
  organizationId?: string | null;
  allowedTools?: Set<string>;
}

interface PosthogOrganizationOption {
  id: string;
  name: string | null;
}

@Injectable()
export class PosthogMcpOAuthService {
  private readonly logger = new Logger(PosthogMcpOAuthService.name);
  private readonly oauthIssuer: string;
  private readonly mcpUrl: string;
  private readonly mcpResourceUrl: string;
  private readonly redirectUri: string;
  private readonly scopes: string[];
  private readonly timeoutMs: number;
  private readonly maxResultBytes: number;

  constructor(
    private readonly configService: ConfigService,
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {
    this.oauthIssuer = this.trimTrailingSlash(this.configService.get('POSTHOG_OAUTH_ISSUER'));
    this.mcpUrl = this.trimTrailingSlash(this.configService.get('POSTHOG_MCP_URL'));
    this.mcpResourceUrl = this.mcpUrl;
    this.redirectUri =
      this.configService.get('POSTHOG_OAUTH_REDIRECT_URI') ??
      `${this.trimTrailingSlash(this.configService.get('APP_URL') ?? 'http://localhost:8080')}/api/posthog/oauth/callback`;
    this.scopes = this.parseScopes(this.configService.get('POSTHOG_OAUTH_SCOPES'));
    this.timeoutMs = this.configService.get('POSTHOG_MCP_HTTP_TIMEOUT_MS');
    this.maxResultBytes = this.configService.get('POSTHOG_MCP_RESULT_MAX_BYTES');
  }

  async getOAuthUrl(
    organizationId: string,
    userId: string,
    options: { returnTo?: PosthogOAuthReturnTarget } = {},
  ): Promise<string> {
    const metadata = await this.getOAuthMetadata();
    if (!metadata.registration_endpoint) {
      throw new BadRequestException('PostHog OAuth registration is unavailable');
    }

    const client = await this.registerClient(metadata);
    const codeVerifier = randomBytes(48).toString('base64url');
    const codeChallenge = this.base64UrlSha256(codeVerifier);
    const rawState =
      options.returnTo === 'desktop'
        ? `${generateBoundOAuthState()}${DESKTOP_RETURN_MARKER}`
        : generateBoundOAuthState(options.returnTo);

    await this.drizzle.db.insert(posthogMcpOAuthStates).values({
      stateHash: hashOAuthSecret(rawState),
      organizationId,
      userId,
      clientId: client.client_id,
      clientSecretEncrypted: client.client_secret
        ? this.tokenEncryption.encrypt(client.client_secret)
        : null,
      codeVerifierEncrypted: this.tokenEncryption.encrypt(codeVerifier),
      redirectUri: this.redirectUri,
      scopes: this.scopes,
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: this.redirectUri,
      scope: this.scopes.join(' '),
      state: rawState,
      resource: this.mcpResourceUrl,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    return `${metadata.authorization_endpoint}?${params.toString()}`;
  }

  async handleCallback(input: { code?: string; state?: string; error?: string }): Promise<string> {
    if (!input.state) {
      return this.completeRedirect('error', input.error ?? 'missing_code');
    }

    const [stateRow] = await this.drizzle.db
      .select()
      .from(posthogMcpOAuthStates)
      .where(
        and(
          eq(posthogMcpOAuthStates.stateHash, hashOAuthSecret(input.state)),
          isNull(posthogMcpOAuthStates.consumedAt),
          gt(posthogMcpOAuthStates.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (!stateRow) {
      return this.completeRedirect('error', 'expired_or_invalid_state');
    }

    // Only the complete state value that matched the stored hash can select
    // the fixed native return target.
    const returnTo: PosthogOAuthReturnTarget | undefined = input.state.endsWith(
      DESKTOP_RETURN_MARKER,
    )
      ? 'desktop'
      : returnTargetFromValidatedOAuthState(input.state);

    await this.drizzle.db
      .update(posthogMcpOAuthStates)
      .set({ consumedAt: new Date() })
      .where(eq(posthogMcpOAuthStates.id, stateRow.id));

    if (input.error) {
      return this.completeRedirect('error', input.error, returnTo);
    }
    if (!input.code) {
      return this.completeRedirect('error', 'missing_code', returnTo);
    }

    try {
      const metadata = await this.getOAuthMetadata();
      const codeVerifier = this.tokenEncryption.decrypt(stateRow.codeVerifierEncrypted);
      const clientSecret = stateRow.clientSecretEncrypted
        ? this.tokenEncryption.decrypt(stateRow.clientSecretEncrypted)
        : undefined;
      const token = await this.exchangeCode(metadata, {
        code: input.code,
        clientId: stateRow.clientId,
        clientSecret,
        redirectUri: stateRow.redirectUri,
        codeVerifier,
      });
      const connectedUser = await this.fetchConnectedUser(metadata, token.access_token);
      const projects = await this.discoverProjects(token.access_token).catch((error) => {
        this.logger.warn(`PostHog project discovery failed: ${String(error)}`);
        return [];
      });
      const defaultProject = projects.length === 1 ? projects[0] : null;

      await this.upsertConfig(
        stateRow.organizationId,
        {
          posthogAccessToken: this.tokenEncryption.encrypt(token.access_token),
          posthogRefreshToken: token.refresh_token
            ? this.tokenEncryption.encrypt(token.refresh_token)
            : undefined,
          posthogTokenType: token.token_type ?? 'Bearer',
          posthogExpiresAt: token.expires_in
            ? new Date(Date.now() + token.expires_in * 1000).toISOString()
            : undefined,
          posthogScope: token.scope ?? stateRow.scopes.join(' '),
          posthogOAuthClientId: stateRow.clientId,
          posthogOAuthClientSecret: clientSecret
            ? this.tokenEncryption.encrypt(clientSecret)
            : undefined,
          posthogMcpResource: this.mcpResourceUrl,
          posthogConnectedUser: connectedUser,
          posthogOrganizationId: defaultProject?.organizationId ?? undefined,
          posthogOrganizationName: defaultProject?.organizationName ?? undefined,
          posthogProjectId: defaultProject?.id,
          posthogProjectName: defaultProject?.name,
          posthogAvailableProjects: projects,
          posthogLastValidationError: null,
        },
        stateRow.userId,
      );

      return this.completeRedirect('success', undefined, returnTo);
    } catch (error) {
      this.logger.error(`PostHog OAuth callback failed: ${String(error)}`);
      return this.completeRedirect('error', 'oauth_exchange_failed', returnTo);
    }
  }

  async getStatus(organizationId: string): Promise<PosthogMcpStatus> {
    const config = await this.getConfig(organizationId);
    if (!config?.posthogAccessToken) return this.disconnected();

    const availableProjects = Array.isArray(config.posthogAvailableProjects)
      ? config.posthogAvailableProjects
      : [];
    const missingScopes = this.getMissingOAuthScopes(config.posthogScope);
    const validationError =
      missingScopes.length > 0
        ? 'Reconnect PostHog to finish setup'
        : config.posthogLastValidationError;
    const hasError = Boolean(validationError);

    return {
      connected: !hasError,
      status: hasError ? 'error' : 'connected',
      connectedUser: config.posthogConnectedUser ?? null,
      organizationId: config.posthogOrganizationId ?? null,
      organizationName: config.posthogOrganizationName ?? null,
      projectId: config.posthogProjectId ?? null,
      projectName: config.posthogProjectName ?? null,
      lastValidationError: validationError ?? null,
      availableProjects,
    };
  }

  async getProjects(organizationId: string): Promise<PosthogProjectOption[]> {
    const config = await this.getConfigOrThrow(organizationId);
    const token = await this.getAccessToken(organizationId);
    try {
      const discovered = await this.discoverProjects(token);
      await this.upsertConfig(organizationId, {
        ...config,
        posthogAvailableProjects: discovered,
        posthogLastValidationError: null,
      });
      return discovered;
    } catch (error) {
      await this.upsertConfig(organizationId, {
        ...config,
        posthogLastValidationError: 'Reconnect PostHog to finish setup',
      });
      this.logger.warn(`PostHog project discovery failed: ${String(error)}`);
      throw new BadRequestException('Reconnect PostHog to finish setup');
    }
  }

  async selectProject(organizationId: string, projectId: string): Promise<PosthogMcpStatus> {
    const config = await this.getConfigOrThrow(organizationId);
    const projects =
      Array.isArray(config.posthogAvailableProjects) && config.posthogAvailableProjects.length > 0
        ? config.posthogAvailableProjects
        : await this.getProjects(organizationId);
    const project = projects.find((candidate) => candidate.id === projectId);
    if (!project) {
      throw new BadRequestException('Select a project from your connected PostHog account');
    }

    await this.upsertConfig(organizationId, {
      ...config,
      posthogProjectId: project.id,
      posthogProjectName: project.name,
      posthogOrganizationId: project.organizationId ?? config.posthogOrganizationId,
      posthogOrganizationName: project.organizationName ?? config.posthogOrganizationName,
      posthogAvailableProjects: projects,
      posthogLastValidationError: null,
    });

    return this.getStatus(organizationId);
  }

  async disconnect(organizationId: string): Promise<void> {
    const existing = await this.getSettingsRow(organizationId);
    if (!existing) return;
    await this.drizzle.db
      .update(organizationIntegrationSettings)
      .set({
        enabled: false,
        config: {},
        updatedAt: new Date(),
      })
      .where(eq(organizationIntegrationSettings.id, existing.id));
  }

  async isReady(organizationId: string): Promise<boolean> {
    const status = await this.getStatus(organizationId);
    return status.status === 'connected';
  }

  async callAllowedTool(
    organizationId: string,
    upstreamToolName: string,
    args: Record<string, unknown>,
    options: { projectId?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    if (!MODEL_EXPOSED_UPSTREAM_TOOLS.has(upstreamToolName)) {
      throw new BadRequestException('PostHog tool is not allowed');
    }

    const config = await this.getConfigOrThrow(organizationId);
    const project =
      upstreamToolName === 'docs-search'
        ? null
        : await this.resolveProjectForTool(organizationId, config, options.projectId);

    const token = await this.getAccessToken(organizationId);
    const result = await this.callMcpTool(upstreamToolName, args, {
      token,
      projectId: project?.id ?? null,
      organizationId: project?.organizationId ?? null,
      allowedTools: MODEL_EXPOSED_UPSTREAM_TOOLS,
    });

    return this.trimAndRedact(result);
  }

  async getAccessToken(organizationId: string): Promise<string> {
    const config = await this.getConfigOrThrow(organizationId);
    if (!config.posthogAccessToken) {
      throw new BadRequestException('PostHog is not connected');
    }

    const expiresAt = config.posthogExpiresAt ? new Date(config.posthogExpiresAt).getTime() : 0;
    const needsResourceBoundToken = config.posthogMcpResource !== this.mcpResourceUrl;
    if (
      !needsResourceBoundToken &&
      (!config.posthogRefreshToken || expiresAt > Date.now() + 60_000)
    ) {
      return this.tokenEncryption.decrypt(config.posthogAccessToken);
    }
    if (needsResourceBoundToken && !config.posthogRefreshToken) {
      throw new BadRequestException('Reconnect PostHog to finish setup');
    }
    if (!config.posthogRefreshToken) {
      return this.tokenEncryption.decrypt(config.posthogAccessToken);
    }

    const metadata = await this.getOAuthMetadata();
    const refreshToken = this.tokenEncryption.decrypt(config.posthogRefreshToken);
    const refreshed = await this.refreshAccessToken(organizationId, config, metadata, {
      refreshToken,
      clientId: config.posthogOAuthClientId,
      clientSecret: config.posthogOAuthClientSecret
        ? this.tokenEncryption.decrypt(config.posthogOAuthClientSecret)
        : undefined,
      resource: this.mcpResourceUrl,
    });

    await this.upsertConfig(organizationId, {
      ...config,
      posthogAccessToken: this.tokenEncryption.encrypt(refreshed.access_token),
      posthogRefreshToken: refreshed.refresh_token
        ? this.tokenEncryption.encrypt(refreshed.refresh_token)
        : config.posthogRefreshToken,
      posthogTokenType: refreshed.token_type ?? config.posthogTokenType ?? 'Bearer',
      posthogExpiresAt: refreshed.expires_in
        ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
        : config.posthogExpiresAt,
      posthogScope: refreshed.scope ?? config.posthogScope,
      posthogMcpResource: this.mcpResourceUrl,
      posthogLastValidationError: null,
    });

    return refreshed.access_token;
  }

  /**
   * Refreshes the access token and converts a rejected refresh token into a
   * reconnect prompt. A 400 or 401 from the OAuth issuer means the stored
   * refresh token can no longer be redeemed, so the integration is flipped to
   * `error` and the caller receives a clean reconnect error, not the raw
   * upstream body.
   */
  private async refreshAccessToken(
    organizationId: string,
    config: PosthogMcpConfig,
    metadata: OAuthServerMetadata,
    input: { refreshToken: string; clientId?: string; clientSecret?: string; resource: string },
  ): Promise<TokenResponse> {
    try {
      return await this.refreshToken(metadata, input);
    } catch (error) {
      if (
        error instanceof PosthogOAuthHttpError &&
        (error.status === 400 || error.status === 401)
      ) {
        await this.upsertConfig(organizationId, {
          ...config,
          posthogLastValidationError: RECONNECT_MESSAGE,
        });
        this.logger.warn(
          `PostHog token refresh rejected (${error.status}); integration marked for reconnect`,
        );
        throw new PosthogReconnectRequiredError();
      }
      throw error;
    }
  }

  private async resolveProjectForTool(
    organizationId: string,
    config: PosthogMcpConfig,
    projectId: string | null | undefined,
  ): Promise<PosthogProjectOption> {
    const projects =
      Array.isArray(config.posthogAvailableProjects) && config.posthogAvailableProjects.length > 0
        ? config.posthogAvailableProjects
        : await this.getProjects(organizationId);
    const explicitProjectId = this.safeString(projectId);
    const configuredProjectId = this.safeString(config.posthogProjectId);
    const requestedProjectId = explicitProjectId ?? configuredProjectId;
    const requestedProject = requestedProjectId
      ? projects.find((candidate) => candidate.id === requestedProjectId)
      : undefined;
    if (requestedProject) {
      return requestedProject;
    }
    if (explicitProjectId) {
      throw new BadRequestException('Select a project from your connected PostHog account');
    }

    if (projects.length === 1) {
      const onlyProject = projects[0];
      await this.upsertConfig(organizationId, {
        ...config,
        posthogProjectId: onlyProject.id,
        posthogProjectName: onlyProject.name,
        posthogOrganizationId: onlyProject.organizationId ?? config.posthogOrganizationId,
        posthogOrganizationName: onlyProject.organizationName ?? config.posthogOrganizationName,
        posthogAvailableProjects: projects,
        posthogLastValidationError: null,
      });
      return onlyProject;
    }

    throw new BadRequestException('Select a PostHog project for this query');
  }

  private async discoverProjects(token: string): Promise<PosthogProjectOption[]> {
    const organizationsPayload = await this.callMcpTool(
      'organizations-list',
      {},
      { token, allowedTools: INTERNAL_DISCOVERY_TOOLS },
    );
    const organizations = this.extractOrganizations(organizationsPayload);
    const projects: PosthogProjectOption[] = [];

    for (const organization of organizations) {
      const payload = await this.callMcpTool(
        'projects-get',
        {},
        {
          token,
          organizationId: organization.id,
          allowedTools: INTERNAL_DISCOVERY_TOOLS,
        },
      );
      projects.push(
        ...this.extractProjects(payload).map((project) => ({
          ...project,
          organizationId: project.organizationId ?? organization.id,
          organizationName: project.organizationName ?? organization.name,
        })),
      );
    }

    if (organizations.length === 0) {
      const payload = await this.callMcpTool(
        'projects-get',
        {},
        { token, allowedTools: INTERNAL_DISCOVERY_TOOLS },
      );
      projects.push(...this.extractProjects(payload));
    }

    return this.normalizeProjects(projects);
  }

  private async callMcpTool(
    upstreamToolName: string,
    args: Record<string, unknown>,
    options: McpRequestOptions,
  ): Promise<Record<string, unknown>> {
    if (options.allowedTools && !options.allowedTools.has(upstreamToolName)) {
      throw new BadRequestException('PostHog tool is not allowed');
    }

    const session = await this.initializeMcpSession(options);
    if (!session.sessionId) {
      throw new Error('PostHog MCP did not return a session id');
    }

    const response = await this.mcpRequest(
      'tools/call',
      { name: upstreamToolName, arguments: args },
      options,
      session.sessionId,
    );

    if (response.error) {
      throw new Error(
        typeof response.error === 'object' && response.error && 'message' in response.error
          ? String((response.error as { message?: unknown }).message)
          : 'PostHog MCP tool call failed',
      );
    }

    const result = this.asRecord(response.result) ?? {};
    const content = Array.isArray(result.content) ? result.content : undefined;
    if (content) {
      const textPart = content
        .map((part) => this.asRecord(part))
        .find((part) => part?.type === 'text' && typeof part.text === 'string');
      if (textPart?.text) {
        try {
          return JSON.parse(String(textPart.text)) as Record<string, unknown>;
        } catch {
          return { text: String(textPart.text) };
        }
      }
    }
    return result;
  }

  private async initializeMcpSession(
    options: McpRequestOptions,
  ): Promise<{ sessionId: string | null }> {
    const response = await this.mcpRequest(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        clientInfo: { name: 'collabute-posthog-mcp', version: '1.0.0' },
        capabilities: {},
      },
      options,
    );
    if (!response.sessionId) {
      throw new Error('PostHog MCP initialize did not return a session id');
    }
    await this.mcpRequest('notifications/initialized', {}, options, response.sessionId, true).catch(
      () => undefined,
    );
    return { sessionId: response.sessionId };
  }

  private async mcpRequest(
    method: string,
    params: Record<string, unknown>,
    options: McpRequestOptions,
    sessionId?: string | null,
    notification = false,
  ): Promise<
    Record<string, unknown> & { sessionId?: string | null; error?: unknown; result?: unknown }
  > {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'Mcp-Protocol-Version': MCP_PROTOCOL_VERSION,
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    if (options.projectId) headers['x-posthog-project-id'] = options.projectId;
    if (options.organizationId) headers['x-posthog-organization-id'] = options.organizationId;

    try {
      const response = await fetch(this.mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          notification
            ? {
                jsonrpc: '2.0',
                method,
                params,
              }
            : {
                jsonrpc: '2.0',
                id: `clbt_${Date.now()}_${Math.random().toString(16).slice(2)}`,
                method,
                params,
              },
        ),
        signal: controller.signal,
      });
      const sessionHeader = this.getMcpSessionHeader(response.headers);
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`PostHog MCP ${response.status}: ${text.slice(0, 500)}`);
      }
      const parsed = this.parseMcpResponse(text);
      return { ...parsed, sessionId: sessionHeader ?? this.extractMcpSessionId(parsed) };
    } finally {
      clearTimeout(timeout);
    }
  }

  private parseMcpResponse(text: string): Record<string, unknown> {
    const trimmed = text.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith('{')) return JSON.parse(trimmed) as Record<string, unknown>;

    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trim())
      .filter((line) => line && line !== '[DONE]');
    const lastJson = dataLines.reverse().find((line) => line.startsWith('{'));
    return lastJson ? (JSON.parse(lastJson) as Record<string, unknown>) : { text };
  }

  private getMcpSessionHeader(headers: Headers): string | null {
    return (
      headers.get('mcp-session-id') ??
      headers.get('Mcp-Session-Id') ??
      headers.get('MCP-Session-Id')
    );
  }

  private extractMcpSessionId(payload: Record<string, unknown>): string | null {
    const direct = this.safeString(payload.sessionId) ?? this.safeString(payload.session_id);
    if (direct) return direct;

    const result = this.asRecord(payload.result);
    if (!result) return null;

    return (
      this.safeString(result.sessionId) ??
      this.safeString(result.session_id) ??
      this.safeString(this.asRecord(result._meta)?.sessionId) ??
      null
    );
  }

  private async registerClient(metadata: OAuthServerMetadata): Promise<RegisteredClient> {
    const response = await this.fetchJson<RegisteredClient>(metadata.registration_endpoint!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Collabute',
        redirect_uris: [this.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });
    if (!response.client_id) {
      throw new BadRequestException('PostHog OAuth client registration failed');
    }
    return response;
  }

  private async exchangeCode(
    metadata: OAuthServerMetadata,
    input: {
      code: string;
      clientId: string;
      clientSecret?: string;
      redirectUri: string;
      codeVerifier: string;
    },
  ): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      code_verifier: input.codeVerifier,
      resource: this.mcpResourceUrl,
    });
    if (input.clientSecret) body.set('client_secret', input.clientSecret);
    return this.fetchJson<TokenResponse>(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  }

  private async refreshToken(
    metadata: OAuthServerMetadata,
    input: { refreshToken: string; clientId?: string; clientSecret?: string; resource: string },
  ): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
      resource: input.resource,
    });
    if (input.clientId) body.set('client_id', input.clientId);
    if (input.clientSecret) body.set('client_secret', input.clientSecret);
    return this.fetchJson<TokenResponse>(metadata.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
  }

  private async fetchConnectedUser(
    metadata: OAuthServerMetadata,
    accessToken: string,
  ): Promise<string | undefined> {
    if (!metadata.userinfo_endpoint) return undefined;
    const payload = await this.fetchJson<Record<string, unknown>>(metadata.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }).catch(() => undefined);
    if (!payload) return undefined;
    return (
      this.safeString(payload.email) ??
      this.safeString(payload.name) ??
      this.safeString(payload.preferred_username) ??
      this.safeString(payload.sub)
    );
  }

  private async getOAuthMetadata(): Promise<OAuthServerMetadata> {
    return this.fetchJson<OAuthServerMetadata>(
      `${this.oauthIssuer}/.well-known/oauth-authorization-server`,
    );
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      const text = await response.text();
      if (!response.ok) {
        throw new PosthogOAuthHttpError(response.status, text.slice(0, 500));
      }
      return JSON.parse(text) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async getConfig(organizationId: string): Promise<PosthogMcpConfig | null> {
    const row = await this.getSettingsRow(organizationId);
    if (!row?.enabled) return null;
    return (row.config ?? {}) as PosthogMcpConfig;
  }

  private async getConfigOrThrow(organizationId: string): Promise<PosthogMcpConfig> {
    const config = await this.getConfig(organizationId);
    if (!config?.posthogAccessToken) {
      throw new BadRequestException('PostHog is not connected');
    }
    return config;
  }

  private async getSettingsRow(organizationId: string) {
    const [row] = await this.drizzle.db
      .select()
      .from(organizationIntegrationSettings)
      .where(
        and(
          eq(organizationIntegrationSettings.organizationId, organizationId),
          eq(organizationIntegrationSettings.integrationType, INTEGRATION_TYPE),
        ),
      )
      .limit(1);
    return row;
  }

  private async upsertConfig(
    organizationId: string,
    config: PosthogMcpConfig,
    installedBy?: string,
  ): Promise<void> {
    const existing = await this.getSettingsRow(organizationId);
    if (existing) {
      await this.drizzle.db
        .update(organizationIntegrationSettings)
        .set({
          enabled: true,
          config: this.stripUndefined(config),
          ...(installedBy ? { installedBy, installedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(organizationIntegrationSettings.id, existing.id));
      return;
    }

    await this.drizzle.db.insert(organizationIntegrationSettings).values({
      organizationId,
      integrationType: INTEGRATION_TYPE,
      enabled: true,
      allowedRoles: ['member', 'pm', 'admin', 'owner'],
      config: this.stripUndefined(config),
      installedBy: installedBy ?? null,
      installedAt: installedBy ? new Date() : null,
    });
  }

  private extractOrganizations(payload: Record<string, unknown>): PosthogOrganizationOption[] {
    const records =
      this.extractArray(payload, ['organizations', 'results', 'data', 'items']) ??
      this.parsePosthogTextRecords(this.safeString(payload.text) ?? '', [
        'id',
        'uuid',
        'organization_id',
        'name',
        'display_name',
        'slug',
      ]);

    return records
      .map((record) => this.asRecord(record))
      .filter((record): record is Record<string, unknown> => Boolean(record))
      .map((record) => ({
        id:
          this.safeString(record.id) ??
          this.safeString(record.uuid) ??
          this.safeString(record.organization_id) ??
          '',
        name:
          this.safeString(record.name) ??
          this.safeString(record.display_name) ??
          this.safeString(record.slug) ??
          null,
      }))
      .filter((organization) => organization.id.length > 0);
  }

  private extractProjects(payload: Record<string, unknown>): PosthogProjectOption[] {
    const records =
      this.extractArray(payload, ['projects', 'results', 'data', 'items']) ??
      this.parsePosthogTextRecords(this.safeString(payload.text) ?? '', [
        'id',
        'uuid',
        'organization',
        'organization_id',
        'organization_name',
        'name',
        'project_id',
        'project_name',
      ]);
    return records
      .map((record) => this.asRecord(record))
      .filter((record): record is Record<string, unknown> => Boolean(record))
      .map((record) => {
        const organization = this.asRecord(record.organization) ?? {};
        return {
          id: this.safeString(record.id) ?? this.safeString(record.project_id) ?? '',
          name:
            this.safeString(record.name) ??
            this.safeString(record.project_name) ??
            'Untitled project',
          organizationId:
            this.safeString(record.organization_id) ??
            this.safeString(organization.id) ??
            this.safeString(record.organization) ??
            null,
          organizationName:
            this.safeString(record.organization_name) ?? this.safeString(organization.name) ?? null,
        };
      })
      .filter((project) => project.id.length > 0);
  }

  private normalizeProjects(projects: PosthogProjectOption[]): PosthogProjectOption[] {
    const unique = new Map<string, PosthogProjectOption>();
    for (const project of projects) {
      unique.set(`${project.organizationId ?? ''}:${project.id}`, project);
    }
    return Array.from(unique.values()).sort((a, b) => {
      const left = `${a.organizationName ?? ''} ${a.name}`.trim().toLowerCase();
      const right = `${b.organizationName ?? ''} ${b.name}`.trim().toLowerCase();
      return left.localeCompare(right);
    });
  }

  private extractArray(payload: Record<string, unknown>, keys: string[]): unknown[] | null {
    if (Array.isArray(payload)) return payload;
    for (const key of keys) {
      const value = payload[key];
      if (Array.isArray(value)) return value;
    }
    for (const nestedKey of ['structuredContent', 'result', 'data']) {
      const nested = this.asRecord(payload[nestedKey]);
      if (!nested) continue;
      for (const key of keys) {
        const value = nested[key];
        if (Array.isArray(value)) return value;
      }
    }
    return null;
  }

  private parsePosthogTextRecords(text: string, allowedKeys: string[]): Record<string, unknown>[] {
    if (!text.trim()) return [];

    const records: Record<string, unknown>[] = [];
    let current: Record<string, unknown> | null = null;
    const allowed = new Set(allowedKeys);

    for (const line of text.split(/\r?\n/)) {
      if (/^"?\d+"?:\s*$/.test(line.trim())) {
        if (current) records.push(current);
        current = {};
        continue;
      }

      const match = line.match(/^\s{2,}([A-Za-z0-9_]+):\s*(.*)$/);
      if (!match || !current) continue;

      const [, key, rawValue] = match;
      if (allowed.has(key)) {
        current[key] = rawValue.trim();
      }
    }

    if (current) records.push(current);
    return records;
  }

  private trimAndRedact(value: Record<string, unknown>): Record<string, unknown> {
    const redacted = this.redact(value);
    const json = JSON.stringify(redacted);
    if (Buffer.byteLength(json, 'utf8') <= this.maxResultBytes) {
      return redacted as Record<string, unknown>;
    }
    return {
      truncated: true,
      maxBytes: this.maxResultBytes,
      preview: json.slice(0, this.maxResultBytes),
    };
  }

  private redact(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((entry) => this.redact(entry));
    if (!value || typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_PATTERN.test(key) ? '[REDACTED]' : this.redact(entry);
    }
    return out;
  }

  private disconnected(): PosthogMcpStatus {
    return {
      connected: false,
      status: 'disconnected',
      connectedUser: null,
      organizationId: null,
      organizationName: null,
      projectId: null,
      projectName: null,
      lastValidationError: null,
      availableProjects: [],
    };
  }

  private completeRedirect(
    status: 'success' | 'error',
    error?: string,
    returnTo?: PosthogOAuthReturnTarget,
  ): string {
    if (returnTo === 'desktop') {
      const params = new URLSearchParams({ integration: 'posthog', status });
      if (status === 'error') params.set('error', safeOAuthErrorCode(error));
      return `collabute://open?${params.toString()}`;
    }
    if (returnTo === 'mobile') {
      return mobileOAuthCompletionUri('posthog', status, error);
    }
    const base = this.getCompletionFrontendUrl();
    const params = new URLSearchParams({ provider: 'posthog', status });
    if (status === 'error') params.set('error', safeOAuthErrorCode(error));
    return `${base}/app/integrations?${params.toString()}`;
  }

  private getCompletionFrontendUrl(): string {
    const configured = this.configService.get('FRONTEND_URL');
    const isProduction = this.configService.get('NODE_ENV') === 'production';

    if (!isProduction || (configured && !this.isLoopbackUrl(configured))) {
      return this.trimTrailingSlash(configured ?? 'http://localhost:3000');
    }

    return this.trimTrailingSlash(
      this.configService.get('LANDING_URL') ?? 'https://collabute.ai',
    );
  }

  private isLoopbackUrl(value: string): boolean {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  }

  private parseScopes(scopeString: string): string[] {
    const configuredScopes = scopeString
      .split(/\s+/)
      .map((scope) => scope.trim())
      .filter(Boolean);
    return Array.from(new Set([...REQUIRED_OAUTH_SCOPES, ...configuredScopes]));
  }

  private getMissingOAuthScopes(scopeString: string | undefined): string[] {
    const granted = new Set(
      (scopeString ?? '')
        .split(/\s+/)
        .map((scope) => scope.trim())
        .filter(Boolean),
    );
    return REQUIRED_OAUTH_SCOPES.filter((scope) => !granted.has(scope));
  }

  private base64UrlSha256(value: string): string {
    return createHash('sha256').update(value).digest('base64url');
  }

  private trimTrailingSlash(value: string): string {
    return value.replace(/\/+$/, '');
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private safeString(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private stripUndefined(value: PosthogMcpConfig): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
  }
}
