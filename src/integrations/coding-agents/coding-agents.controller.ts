import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import { CodingAgentsService } from './coding-agents.service';
import {
  CodingAgentConnectSchema,
  CodingAgentProviderSchema,
  CodingAgentValidateSchema,
  type CodingAgentProviderId,
} from './coding-agents.types';

@Controller('api/coding-agents')
export class CodingAgentsController {
  constructor(
    private readonly codingAgents: CodingAgentsService,
    private readonly permissionsService: PermissionsService,
  ) {}

  @Get(':provider/status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async status(@CurrentUser() user: RequestUser, @Param('provider') providerParam: string) {
    const provider = this.parseProvider(providerParam);
    const organizationId = this.requireOrganization(user);
    await this.assertCanUse(user, organizationId, provider);
    return this.codingAgents.getStatus(organizationId, provider);
  }

  @Post(':provider/connect')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async connect(
    @CurrentUser() user: RequestUser,
    @Param('provider') providerParam: string,
    @Body() body: unknown,
  ) {
    const provider = this.parseProvider(providerParam);
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, provider, 'connect');
    const input = CodingAgentConnectSchema.parse(body);
    const status = await this.codingAgents.connect(organizationId, provider, input);
    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      {
        action: 'integration:connected',
        resourceType: 'integration',
        metadata: { integrationType: provider },
      },
    );
    return status;
  }

  @Post(':provider/validate')
  @RequirePermissions(Permission.INTEGRATION_CONNECT)
  async validate(
    @CurrentUser() user: RequestUser,
    @Param('provider') providerParam: string,
    @Body() body: unknown,
  ) {
    const provider = this.parseProvider(providerParam);
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, provider, 'connect');
    const input = CodingAgentValidateSchema.parse(body);
    return this.codingAgents.validate(provider, input.apiKey);
  }

  @Post(':provider/disconnect')
  @RequirePermissions(Permission.INTEGRATION_DISCONNECT)
  async disconnect(@CurrentUser() user: RequestUser, @Param('provider') providerParam: string) {
    const provider = this.parseProvider(providerParam);
    const organizationId = this.requireOrganization(user);
    await this.assertCanManage(user, organizationId, provider, 'disconnect');
    const result = await this.codingAgents.disconnect(organizationId, provider);
    await this.permissionsService.logActivity(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      {
        action: 'integration:disconnected',
        resourceType: 'integration',
        metadata: { integrationType: provider },
      },
    );
    return result;
  }

  private parseProvider(value: string): CodingAgentProviderId {
    const parsed = CodingAgentProviderSchema.safeParse(value);
    if (!parsed.success) {
      throw new BadRequestException(`Unsupported coding agent: ${value}`);
    }
    return parsed.data;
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
    provider: CodingAgentProviderId,
    action: 'connect' | 'disconnect',
  ): Promise<void> {
    const canManage = await this.permissionsService.canManageIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      provider,
      action,
    );
    if (!canManage) {
      throw new ForbiddenException(`You do not have permission to ${action} ${provider}`);
    }
  }

  private async assertCanUse(
    user: RequestUser,
    organizationId: string,
    provider: CodingAgentProviderId,
  ): Promise<void> {
    const canUse = await this.permissionsService.canUseIntegration(
      {
        userId: user.id,
        organizationId,
        role: this.userRole(user),
      },
      provider,
    );
    if (!canUse) {
      throw new ForbiddenException(`You do not have access to the ${provider} integration`);
    }
  }

  private userRole(user: RequestUser): 'member' | 'pm' | 'admin' | 'owner' {
    return (user.membership?.role ?? 'member') as 'member' | 'pm' | 'admin' | 'owner';
  }
}
