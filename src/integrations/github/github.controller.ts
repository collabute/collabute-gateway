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
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Public } from '@/core/common/decorators/public.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { GithubAppService } from './github-app.service';
import { GithubOAuthCallbackSchema, parseGithubReturnTarget } from './github.types';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

@Controller('api/github')
export class GithubController {
  constructor(
    private readonly permissionsService: PermissionsService,
    private readonly githubApp: GithubAppService,
  ) {}

  @Get('oauth/url')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async getOAuthUrl(
    @CurrentUser() user: RequestUser,
    @Query('returnTo') returnTo?: string,
  ): Promise<{ url: string }> {
    const missing = this.githubApp.getMissingConfiguration();
    if (missing.length > 0) {
      throw new BadRequestException(
        `GitHub integration is not configured. Missing: ${missing.join(', ')}`,
      );
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    await this.assertCanManage(user, organizationId, 'connect');

    return {
      url: await this.githubApp.getInstallUrl(organizationId, user.id, {
        returnTo: parseGithubReturnTarget(returnTo),
      }),
    };
  }

  // GitHub sends users to the app's registered callback URL, which has been
  // configured both with and without /oauth. Answer on both.
  @Get(['oauth/callback', 'callback'])
  @Public()
  async callback(
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ): Promise<void> {
    const parsed = GithubOAuthCallbackSchema.safeParse(query);
    if (!parsed.success) {
      const state = typeof query.state === 'string' ? query.state : undefined;
      res.redirect(this.githubApp.resolveErrorRedirect('invalid_callback', state));
      return;
    }

    if (parsed.data.error) {
      res.redirect(this.githubApp.resolveErrorRedirect(parsed.data.error, parsed.data.state));
      return;
    }

    const installationId =
      parsed.data.installation_id === undefined ? undefined : String(parsed.data.installation_id);

    try {
      const result = await this.githubApp.handleCallback({
        installationId,
        code: parsed.data.code,
        state: parsed.data.state,
      });

      if (result.organizationId && result.installedBy) {
        await this.permissionsService.logActivity(
          {
            userId: result.installedBy,
            organizationId: result.organizationId,
            role: 'owner',
          },
          {
            action: 'integration:connected',
            resourceType: 'integration',
            metadata: {
              integrationType: 'github',
              setupAction: parsed.data.setup_action ?? 'install',
            },
          },
        );
      }

      res.redirect(result.redirectUrl);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'OAuth callback failed';
      res.redirect(this.githubApp.resolveErrorRedirect(message, parsed.data.state));
    }
  }

  @Post('webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  async webhook(
    @Req() request: RawBodyRequest,
    @Headers('x-hub-signature-256') signature?: string,
    @Headers('x-github-event') event?: string,
  ): Promise<{ received: true }> {
    const rawBody = request.rawBody;
    if (!rawBody) {
      throw new BadRequestException('Missing webhook body');
    }

    await this.githubApp.handleWebhook(rawBody, signature, event ?? '');
    return { received: true };
  }

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async status(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    return this.githubApp.getStatus(organizationId);
  }

  @Get('repos')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listRepos(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    return { items: await this.githubApp.listRepos(organizationId) };
  }

  @Get('list-repos')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listReposAlias(@CurrentUser() user: RequestUser) {
    return this.listRepos(user);
  }

  @Get('branches')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async listBranches(
    @CurrentUser() user: RequestUser,
    @Query('repo') repo?: string,
  ) {
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    if (!repo?.trim()) {
      throw new BadRequestException('repo is required');
    }
    return { items: await this.githubApp.listBranches(organizationId, repo) };
  }

  @Post('disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser): Promise<{ success: true }> {
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, 'disconnect');
    await this.githubApp.disconnect(organizationId);
    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      {
        action: 'integration:disconnected',
        resourceType: 'integration',
        metadata: { integrationType: 'github' },
      },
    );
    return { success: true };
  }

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return organizationId;
  }

  private async assertCanManage(
    user: RequestUser,
    organizationId: string,
    action: 'connect' | 'disconnect',
  ): Promise<void> {
    const canManage = await this.permissionsService.canManageIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      'github',
      action,
    );
    if (!canManage) {
      throw new ForbiddenException(`You do not have permission to ${action} GitHub`);
    }
  }

  private async assertCanUse(user: RequestUser, organizationId: string): Promise<void> {
    const canUse = await this.permissionsService.canUseIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      'github',
    );
    if (!canUse) {
      throw new ForbiddenException('You do not have access to the GitHub integration');
    }
  }

  private userRole(user: RequestUser): 'member' | 'pm' | 'admin' | 'owner' {
    return (user.membership?.role ?? 'member') as 'member' | 'pm' | 'admin' | 'owner';
  }
}
