import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  InternalServerErrorException,
  Logger,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { PosthogMcpOAuthService } from './posthog-mcp-oauth.service';
import type { PosthogMcpStatus, PosthogProjectOption } from './posthog-mcp.types';

@Controller('api/posthog')
export class PosthogMcpController {
  private readonly logger = new Logger(PosthogMcpController.name);

  constructor(
    private readonly permissions: PermissionsService,
    private readonly posthog: PosthogMcpOAuthService,
  ) {}

  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async oauthUrl(@CurrentUser() user: RequestUser): Promise<{ url: string }> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, 'connect');
    try {
      return { url: await this.posthog.getOAuthUrl(organizationId, user.id) };
    } catch (error) {
      this.logger.error(
        `Failed to start PostHog OAuth for org ${organizationId}: ${this.describeError(error)}`,
      );
      throw new InternalServerErrorException(
        'Failed to start PostHog connection. Please try again.',
      );
    }
  }

  @Get('oauth/callback')
  @Public()
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    if (error) {
      res.redirect(`/auth/oauth/complete?provider=posthog&status=error&error=${encodeURIComponent(error)}`);
      return;
    }
    if (!code || !state) {
      res.redirect('/auth/oauth/complete?provider=posthog&status=error&error=missing_code');
      return;
    }
    const redirectUrl = await this.posthog.handleCallback({ code, state });
    res.redirect(redirectUrl);
  }

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async status(@CurrentUser() user: RequestUser): Promise<PosthogMcpStatus> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    return this.posthog.getStatus(organizationId);
  }

  @Get('projects')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async projects(@CurrentUser() user: RequestUser): Promise<PosthogProjectOption[]> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    return this.posthog.getProjects(organizationId);
  }

  @Post('select-project')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async selectProject(
    @CurrentUser() user: RequestUser,
    @Body() body: { projectId?: string },
  ): Promise<PosthogMcpStatus> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, 'configure');
    if (!body.projectId?.trim()) {
      throw new BadRequestException('projectId is required');
    }
    return this.posthog.selectProject(organizationId, body.projectId.trim());
  }

  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, 'disconnect');
    await this.posthog.disconnect(organizationId);
    return { success: true };
  }

  private requireOrganization(user: RequestUser): string {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return user.activeOrganizationId;
  }

  private async assertCanManage(
    user: RequestUser,
    organizationId: string,
    action: 'connect' | 'configure' | 'disconnect',
  ): Promise<void> {
    const canManage = await this.permissions.canManageIntegration(
      { userId: user.id, organizationId, role: this.userRole(user) },
      'posthog',
      action,
    );
    if (!canManage) {
      throw new ForbiddenException(`You do not have permission to ${action} PostHog`);
    }
  }

  private async assertCanUse(user: RequestUser, organizationId: string): Promise<void> {
    const canUse = await this.permissions.canUseIntegration(
      { userId: user.id, organizationId, role: this.userRole(user) },
      'posthog',
    );
    if (!canUse) {
      throw new ForbiddenException('You do not have access to the PostHog integration');
    }
  }

  private userRole(user: RequestUser): 'member' | 'pm' | 'admin' | 'owner' {
    const role = user.membership?.role;
    return role === 'owner' || role === 'admin' || role === 'pm' ? role : 'member';
  }

  private describeError(error: unknown): string {
    const parts: string[] = [];
    let current: unknown = error;
    let depth = 0;

    while (current && depth < 5) {
      const err = current as {
        code?: unknown;
        constraint?: unknown;
        detail?: unknown;
        message?: unknown;
        cause?: unknown;
      };

      if (typeof err.code === 'string') parts.push(`code=${err.code}`);
      if (typeof err.constraint === 'string') parts.push(`constraint=${err.constraint}`);
      if (typeof err.detail === 'string') parts.push(`detail=${err.detail}`);

      current = err.cause;
      depth += 1;
    }

    if (parts.length > 0) {
      return parts.join(' ');
    }

    return error instanceof Error ? error.message : 'Unknown error';
  }
}
