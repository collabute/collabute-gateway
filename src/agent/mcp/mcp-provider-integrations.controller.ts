import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { GithubAppService } from '@/integrations/github/github-app.service';
import type { GithubConnectionStatus } from '@/integrations/github/github.types';
import { Permission } from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';

@Controller('api/mcp/provider-integrations')
export class McpProviderIntegrationsController {
  constructor(
    private readonly githubApp: GithubAppService,
    private readonly permissionsService: PermissionsService,
  ) {}

  @Get(':provider/status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(
    @CurrentUser() user: RequestUser,
    @Param('provider') provider: string,
  ): Promise<GithubConnectionStatus> {
    this.assertGithub(provider);
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId);
    return this.githubApp.getStatus(organizationId);
  }

  @Post(':provider/connect')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  connect(@Param('provider') provider: string): never {
    this.assertGithub(provider);
    throw new BadRequestException(
      'GitHub PAT connect is no longer supported. Install the Collabute GitHub App via /api/github/oauth/url.',
    );
  }

  @Delete(':provider')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(
    @CurrentUser() user: RequestUser,
    @Param('provider') provider: string,
  ): Promise<{ success: boolean }> {
    this.assertGithub(provider);
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, 'disconnect');
    await this.githubApp.disconnect(organizationId);
    return { success: true };
  }

  private assertGithub(provider: string): asserts provider is 'github' {
    if (provider !== 'github') {
      throw new BadRequestException(`Unsupported MCP provider: ${provider}`);
    }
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
