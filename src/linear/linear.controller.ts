import {
  BadRequestException,
  Controller,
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
import { RequireAdmin } from '@/common/decorators/require-admin.decorator';
import { ConfigService } from '@/config/config.service';
import { LinearOAuthService } from './linear-oauth.service';
import { LinearAgentService } from './linear-agent.service';
import type { LinearOAuthCallbackInput } from './linear.types';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

interface RequestUser {
  id: string;
  email: string;
  organizationId?: string;
  membership?: {
    role: string;
  };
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
  ) {}

  // ============================================================================
  // User OAuth Endpoints
  // ============================================================================

  /**
   * Initiate user OAuth flow - redirects to Linear.
   * Admin-only: Only admins/owners can install integrations.
   */
  @Get('oauth/install')
  @RequireAdmin()
  initiateUserOAuth(
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getUserInstallUrl(
      user.organizationId,
      user.id,
    );
    res.redirect(url);
  }

  /**
   * Get user OAuth URL as JSON (for desktop app).
   * Admin-only.
   */
  @Get('oauth/url')
  @RequireAdmin()
  getUserOAuthUrl(@CurrentUser() user: RequestUser): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear integration is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getUserInstallUrl(
      user.organizationId,
      user.id,
    );
    return { url };
  }

  // ============================================================================
  // Agent OAuth Endpoints
  // ============================================================================

  /**
   * Initiate agent OAuth flow - redirects to Linear with actor=app.
   * Admin-only.
   */
  @Get('agent/oauth/install')
  @RequireAdmin()
  initiateAgentOAuth(
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ): void {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear Agent is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getAgentInstallUrl(
      user.organizationId,
      user.id,
    );
    res.redirect(url);
  }

  /**
   * Get agent OAuth URL as JSON (for programmatic access).
   * Admin-only.
   */
  @Get('agent/oauth/url')
  @RequireAdmin()
  getAgentOAuthUrl(@CurrentUser() user: RequestUser): { url: string } {
    if (!this.oauthService.isConfigured()) {
      throw new BadRequestException('Linear Agent is not configured');
    }

    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    const url = this.oauthService.getAgentInstallUrl(
      user.organizationId,
      user.id,
    );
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
    const frontendUrl =
      this.configService.get('FRONTEND_URL') ??
      this.configService.get('APP_URL') ??
      'http://localhost:3000';

    // Handle OAuth errors from Linear
    if (query.error) {
      res.redirect(
        `${frontendUrl}/auth/oauth/complete?provider=linear&status=error&error=${encodeURIComponent(query.error)}`,
      );
      return;
    }

    if (!query.code || !query.state) {
      res.redirect(
        `${frontendUrl}/auth/oauth/complete?provider=linear&status=error&error=missing_params`,
      );
      return;
    }

    try {
      const result = await this.oauthService.handleCallback(
        query.code,
        query.state,
      );

      // Use different provider names for user vs agent flows
      const provider = result.type === 'agent' ? 'linear-agent' : 'linear';
      res.redirect(
        `${frontendUrl}/auth/oauth/complete?provider=${provider}&status=success`,
      );
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error';
      res.redirect(
        `${frontendUrl}/auth/oauth/complete?provider=linear&status=error&error=${encodeURIComponent(errorMessage)}`,
      );
    }
  }

  // ============================================================================
  // Status Endpoints
  // ============================================================================

  /**
   * Get user workspace connection status.
   * Authenticated but not admin-only.
   */
  @Get('status')
  async getUserStatus(@CurrentUser() user: RequestUser) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.oauthService.getWorkspaceStatus(user.organizationId);
  }

  /**
   * Get agent installation status.
   * Authenticated but not admin-only.
   */
  @Get('agent/status')
  async getAgentStatus(@CurrentUser() user: RequestUser) {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    return this.oauthService.getAgentInstallationStatus(user.organizationId);
  }

  // ============================================================================
  // Disconnect Endpoints
  // ============================================================================

  /**
   * Disconnect user workspace.
   * Admin-only.
   */
  @Post('disconnect')
  @RequireAdmin()
  async disconnectWorkspace(
    @CurrentUser() user: RequestUser,
  ): Promise<{ success: true }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.oauthService.disconnectWorkspace(user.organizationId);
    return { success: true };
  }

  /**
   * Disconnect agent installation.
   * Admin-only.
   */
  @Post('agent/disconnect')
  @RequireAdmin()
  async disconnectAgent(
    @CurrentUser() user: RequestUser,
  ): Promise<{ success: true }> {
    if (!user.organizationId) {
      throw new BadRequestException('User must be part of an organization');
    }

    await this.oauthService.disconnectAgent(user.organizationId);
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
