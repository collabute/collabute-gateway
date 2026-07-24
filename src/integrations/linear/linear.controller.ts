import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Body,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import { ConfigService } from '@/core/config/config.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { LinearOAuthService } from './linear-oauth.service';
import { LinearAgentService } from './linear-agent.service';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { LinearOAuthCallbackInput } from './linear.types';
import { getLinearOAuthErrorCode } from './linear-oauth.errors';
import type { RequestUser } from '@/identity/session/types';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

/**
 * Unified Linear Controller
 *
 * Handles all Linear OAuth and integration endpoints:
 * - User OAuth: /api/linear/oauth/*
 * - Agent OAuth: /api/linear/agent/oauth/*
 * - Status endpoints: /api/linear/status, /api/linear/agent/status
 * - Disconnect endpoints: /api/linear/disconnect, /api/linear/agent/disconnect
 * - Agent webhook: /api/linear/agent/webhook
 */
const MAX_IMAGE_PROXY_SIZE = 10 * 1024 * 1024; // 10 MB

@Controller('api/linear')
export class LinearController {
  private readonly logger = new Logger(LinearController.name);

  constructor(
    private readonly oauthService: LinearOAuthService,
    private readonly agentService: LinearAgentService,
    private readonly permissionsService: PermissionsService,
    private readonly configService: ConfigService,
    private readonly entitlementService: EntitlementService,
  ) {}

  // ============================================================================
  // User OAuth Endpoints
  // ============================================================================

  /**
   * Initiate user OAuth flow - redirects to Linear.
   * Requires integration:connect permission.
   */
  @Get('oauth/install')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async initiateUserOAuth(
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ): Promise<void> {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.assertPremiumIntegrationAccess(organizationId);
    const url = this.oauthService.getUserInstallUrl(organizationId, user.id);
    res.redirect(url);
  }

  /**
   * Get user OAuth URL as JSON (for desktop app).
   * Requires integration:connect permission.
   */
  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async getUserOAuthUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): Promise<{ url: string }> {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.assertPremiumIntegrationAccess(organizationId);
    const url = this.oauthService.getUserInstallUrl(organizationId, user.id, {
      returnTo:
        returnTo === 'mobile'
          ? 'mobile'
          : returnTo === 'web'
            ? 'web'
            : returnTo === 'desktop'
              ? 'desktop'
              : undefined,
    });
    return { url };
  }

  private async assertPremiumIntegrationAccess(organizationId: string): Promise<void> {
    const entitlement = await this.entitlementService.getEntitlement(organizationId);
    if (entitlement.gates.canUsePremiumIntegrations) return;

    const code = entitlement.gates.reason ?? 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN';
    throw new ForbiddenException({
      code,
      message:
        code === 'PAST_DUE'
          ? 'Your workspace billing is past due. Update payment to keep using premium integrations.'
          : 'This feature requires a paid plan. Upgrade to Teams to continue.',
    });
  }

  // ============================================================================
  // Agent OAuth Endpoints
  // ============================================================================

  /**
   * Initiate agent OAuth flow - redirects to Linear with actor=app.
   * Requires integration:connect permission.
   */
  @Get('agent/oauth/install')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  initiateAgentOAuth(@CurrentUser() user: RequestUser, @Res() res: Response): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear Agent is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getAgentInstallUrl(organizationId, user.id);
    res.redirect(url);
  }

  /**
   * Get agent OAuth URL as JSON (for programmatic access).
   * Requires integration:connect permission.
   */
  @Get('agent/oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  getAgentOAuthUrl(@CurrentUser() user: RequestUser): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear Agent is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getAgentInstallUrl(organizationId, user.id);
    return { url };
  }

  // ============================================================================
  // Unified OAuth Callback
  // ============================================================================

  /**
   * Unified OAuth callback handler.
   * Handles both user and agent flows based on state.type.
   * Public endpoint - no auth required (OAuth callback).
   */
  @Get('oauth/callback')
  @Public()
  async handleOAuthCallback(
    @Query() query: LinearOAuthCallbackInput,
    @Res() res: Response,
  ): Promise<void> {
    // Handle OAuth errors from Linear
    if (query.error) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('linear', 'error', query.error, query.state),
      );
      return;
    }

    if (!query.code || !query.state) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('linear', 'error', 'missing_params', query.state),
      );
      return;
    }

    try {
      const result = await this.oauthService.handleCallback(query.code, query.state);

      // Use different provider names for user vs agent flows
      const provider = result.type === 'agent' ? 'linear-agent' : 'linear';
      res.redirect(
        this.oauthService.resolveCallbackRedirect(provider, 'success', undefined, query.state),
      );
    } catch (err) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect(
          'linear',
          'error',
          getLinearOAuthErrorCode(err),
          query.state,
        ),
      );
    }
  }

  // ============================================================================
  // Status Endpoints
  // ============================================================================

  /**
   * Get user workspace connection status.
   * Requires integration:view and role in allowedRoles (when org settings exist).
   */
  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getUserStatus(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const canUse = await this.permissionsService.canUseIntegration(
      {
        userId: user.id,
        organizationId,
        role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
      },
      'linear',
    );
    if (!canUse) {
      throw new ForbiddenException('You do not have access to the Linear integration');
    }

    return this.oauthService.getWorkspaceStatus(organizationId);
  }

  /**
   * Get agent installation status.
   * Requires integration:view permission.
   */
  @Get('agent/status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getAgentStatus(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.oauthService.getAgentInstallationStatus(organizationId);
  }

  @Get('teams')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async listTeams(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.oauthService.listTeams(organizationId);
  }

  @Post('teams/default')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async setDefaultTeam(@CurrentUser() user: RequestUser, @Body() body: { teamId?: string }) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }
    if (!body.teamId) {
      throw new BadRequestException('teamId is required');
    }

    return this.oauthService.setDefaultTeam(organizationId, body.teamId);
  }

  // ============================================================================
  // Disconnect Endpoints
  // ============================================================================

  /**
   * Disconnect user workspace.
   * Requires integration:disconnect permission.
   */
  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnectWorkspace(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.oauthService.disconnectWorkspace(organizationId);

    // Log activity
    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
      },
      {
        action: 'integration:disconnected',
        resourceType: 'integration',
        metadata: { integrationType: 'linear' },
      },
    );

    return { success: true };
  }

  /**
   * Disconnect agent installation.
   * Requires integration:disconnect permission.
   */
  @Post('agent/disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnectAgent(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.oauthService.disconnectAgent(organizationId);

    // Log activity
    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
      },
      {
        action: 'integration:agent_disconnected',
        resourceType: 'integration',
        metadata: { integrationType: 'linear_agent' },
      },
    );

    return { success: true };
  }

  // ============================================================================
  // Image Proxy
  // ============================================================================

  /**
   * Proxy authenticated image requests to uploads.linear.app via the task service.
   */
  @Get('image-proxy')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async proxyImage(
    @CurrentUser() user: RequestUser,
    @Query('url') url: string,
    @Res() res: Response,
  ): Promise<void> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    // Validate URL against SSRF: parse and check hostname + protocol
    try {
      const parsed = new URL(url ?? '');
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'uploads.linear.app') {
        throw new BadRequestException('Only uploads.linear.app URLs are allowed');
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException('Only uploads.linear.app URLs are allowed');
    }

    const taskServiceUrl = this.configService.get('TASK_SERVICE_URL') || 'http://localhost:3004';
    const internalKey = this.configService.get('INTERNAL_SERVICE_KEY');

    const headers: Record<string, string> = {
      'x-user-id': user.id,
      'x-organization-id': organizationId,
    };
    if (user.membership?.role) {
      headers['x-user-role'] = user.membership.role;
    }
    if (user.permissions?.length) {
      headers['x-user-permissions'] = user.permissions.join(',');
    }
    if (internalKey) {
      headers['x-internal-service-key'] = internalKey;
    }

    try {
      const upstream = await fetch(
        `${taskServiceUrl}/linear/image-proxy?url=${encodeURIComponent(url)}`,
        { headers },
      );

      if (!upstream.ok) {
        const body = await upstream.text().catch(() => '');
        res.status(upstream.status).json({ error: body || 'Failed to fetch image' });
        return;
      }

      // Reject responses that exceed the size limit
      const contentLength = Number(upstream.headers.get('content-length') ?? '0');
      if (contentLength > MAX_IMAGE_PROXY_SIZE) {
        res.status(413).json({ error: 'Image exceeds maximum allowed size' });
        return;
      }

      const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=3600');

      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.send(buffer);
    } catch (error) {
      this.logger.error('Image proxy failed', { error });
      res.status(502).json({ error: 'Image proxy failed' });
    }
  }

  // ============================================================================
  // Agent Webhook Handler
  // ============================================================================

  /**
   * Handle webhook from Linear for agent session events.
   * Public endpoint - webhook signature validation is done in the service.
   */
  @Post('agent/webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  async handleAgentWebhook(
    @Req() request: RawBodyRequest,
    @Headers('linear-signature') signatureHeader?: string,
  ): Promise<{ received: true }> {
    const payload = request.rawBody?.toString('utf8');
    if (!payload) {
      throw new BadRequestException('Missing webhook body');
    }

    await this.agentService.handleWebhook(payload, signatureHeader);

    return { received: true };
  }
}
