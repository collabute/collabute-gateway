import { BadRequestException, Controller, Delete, Get, Param } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { AgentAccessService } from './agent-access.service';

@Controller('api/mcp-connections')
export class AgentAccessController {
  constructor(private readonly agentAccess: AgentAccessService) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    return this.agentAccess.listMcpConnections(user.id, this.requireOrganization(user));
  }

  @Delete(':id')
  async revoke(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    await this.agentAccess.revokeMcpConnection(id, user.id, this.requireOrganization(user));
    return { success: true };
  }

  private requireOrganization(user: RequestUser): string {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return user.activeOrganizationId;
  }
}
