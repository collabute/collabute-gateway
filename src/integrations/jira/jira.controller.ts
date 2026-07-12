import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { JiraOAuthService } from './jira-oauth.service';
import type { JiraOAuthCallbackInput } from './jira.types';
import type { RequestUser } from '@/identity/session/types';

/**
 * Jira Controller
 *
 * Handles Jira OAuth and integration endpoints:
 * - OAuth: /api/jira/oauth/*
 * - Status: /api/jira/status
 * - Disconnect: /api/jira/disconnect
 */
@Controller('api/jira')
export class JiraController {
  private readonly logger = new Logger(JiraController.name);

  constructor(
    private readonly oauthService: JiraOAuthService,
    private readonly permissionsService: PermissionsService,
  ) {}

  // ============================================================================
  // OAuth Endpoints
  // ============================================================================

  /**
   * Initiate Jira OAuth flow - redirects to Atlassian.
   */
  @Get('oauth/install')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  initiateOAuth(@CurrentUser() user: RequestUser, @Res() res: Response): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Jira integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getInstallUrl(organizationId, user.id);
    res.redirect(url);
  }

  /**
   * Get Jira OAuth URL as JSON (for desktop app).
   */
  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  getOAuthUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Jira integration is not configured');
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getInstallUrl(organizationId, user.id, {
      returnTo: returnTo === 'mobile' ? 'mobile' : returnTo === 'web' ? 'web' : undefined,
    });
    return { url };
  }

  /**
   * OAuth callback handler.
   * Public endpoint - no auth required (OAuth callback).
   */
  @Get('oauth/callback')
  @Public()
  async handleOAuthCallback(
    @Query() query: JiraOAuthCallbackInput,
    @Res() res: Response,
  ): Promise<void> {
    if (query.error) {
      res.redirect(this.oauthService.resolveCallbackRedirect('error', query.error, query.state));
      return;
    }

    if (!query.code || !query.state) {
      res.redirect(
        this.oauthService.resolveCallbackRedirect('error', 'missing_params', query.state),
      );
      return;
    }

    try {
      await this.oauthService.handleCallback(query.code, query.state);
      res.redirect(this.oauthService.resolveCallbackRedirect('success', undefined, query.state));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';
      res.redirect(this.oauthService.resolveCallbackRedirect('error', errorMessage, query.state));
    }
  }

  // ============================================================================
  // Status Endpoints
  // ============================================================================

  /**
   * Get Jira connection status.
   */
  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser) {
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
      'jira',
    );
    if (!canUse) {
      throw new ForbiddenException('You do not have access to the Jira integration');
    }

    return this.oauthService.getWorkspaceStatus(organizationId);
  }

  @Get('projects')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async listProjects(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.oauthService.listProjects(organizationId);
  }

  @Post('default-project')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async setDefaultProject(@CurrentUser() user: RequestUser, @Body() body: { projectId?: string }) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }
    if (!body.projectId) {
      throw new BadRequestException('projectId is required');
    }

    return this.oauthService.setDefaultProject(organizationId, body.projectId);
  }

  // ============================================================================
  // Disconnect Endpoints
  // ============================================================================

  /**
   * Disconnect Jira workspace.
   */
  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.oauthService.disconnectWorkspace(organizationId);

    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
      },
      {
        action: 'integration:disconnected',
        resourceType: 'integration',
        metadata: { integrationType: 'jira' },
      },
    );

    return { success: true };
  }
}
