import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Body,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import { LinearOAuthService } from './linear-oauth.service';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { LinearOAuthCallbackInput } from './linear.types';
import { getLinearOAuthErrorCode } from './linear-oauth.errors';
import type { RequestUser } from '@/identity/session/types';

/**
 * Unified Linear Controller
 *
 * Handles all Linear OAuth and integration endpoints:
 * - User OAuth: /api/linear/oauth/*
 * - Agent OAuth: /api/linear/agent/oauth/*
 * - Status endpoints: /api/linear/status, /api/linear/agent/status
 * - Disconnect endpoints: /api/linear/disconnect, /api/linear/agent/disconnect
 */

@Controller('api/linear')
export class LinearController {
  constructor(
    private readonly oauthService: LinearOAuthService,
    private readonly permissionsService: PermissionsService,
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

    await this.assertPremiumIntegrationAccess(organizationId, user.id);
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

    await this.assertPremiumIntegrationAccess(organizationId, user.id);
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

  private async assertPremiumIntegrationAccess(
    organizationId: string,
    userId: string,
  ): Promise<void> {
    if (isBillingV2Enabled()) {
      assertPersonalGate(
        await this.entitlementService.getUserEntitlement(userId),
        'canUsePremiumIntegrations',
      );
      return;
    }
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
}
