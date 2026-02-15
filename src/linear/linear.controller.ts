import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/permissions/permissions.guard';
import { Permission } from '@/permissions/permissions.constants';
import { ConfigService } from '@/config/config.service';
import { LinearOAuthService } from './linear-oauth.service';
import { LinearAgentService } from './linear-agent.service';
import { PermissionsService } from '@/permissions/permissions.service';
import type { LinearOAuthCallbackInput } from './linear.types';
import type { RequestUser } from '@/session/types';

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
@Controller('api/linear')
export class LinearController {
  constructor(
    private readonly oauthService: LinearOAuthService,
    private readonly agentService: LinearAgentService,
    private readonly configService: ConfigService,
    private readonly permissionsService: PermissionsService,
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
  initiateUserOAuth(@CurrentUser() user: RequestUser, @Res() res: Response): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getUserInstallUrl(organizationId, user.id);
    res.redirect(url);
  }

  /**
   * Get user OAuth URL as JSON (for desktop app).
   * Requires integration:connect permission.
   */
  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  getUserOAuthUrl(@CurrentUser() user: RequestUser): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getUserInstallUrl(organizationId, user.id);
    return { url };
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
    // OAuth completion page is served by the gateway itself (OAuthCallbackController)
    const gatewayUrl = this.configService.get('APP_URL') ?? 'http://localhost:8080';

    // Handle OAuth errors from Linear
    if (query.error) {
      res.redirect(
        `${gatewayUrl}/auth/oauth/complete?provider=linear&status=error&error=${encodeURIComponent(query.error)}`,
      );
      return;
    }

    if (!query.code || !query.state) {
      res.redirect(
        `${gatewayUrl}/auth/oauth/complete?provider=linear&status=error&error=missing_params`,
      );
      return;
    }

    try {
      const result = await this.oauthService.handleCallback(query.code, query.state);

      // Use different provider names for user vs agent flows
      const provider = result.type === 'agent' ? 'linear-agent' : 'linear';
      res.redirect(`${gatewayUrl}/auth/oauth/complete?provider=${provider}&status=success`);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';
      res.redirect(
        `${gatewayUrl}/auth/oauth/complete?provider=linear&status=error&error=${encodeURIComponent(errorMessage)}`,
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
