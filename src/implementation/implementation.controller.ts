import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import {
  Permission,
  type IntegrationTypeValue,
  type RoleValue,
} from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { ImplementationService } from './implementation.service';
import { createImplementationBodySchema, type CodingAgentProvider } from './implementation.types';

@Controller('api/implementations')
export class ImplementationController {
  constructor(
    private readonly implementations: ImplementationService,
    private readonly permissions: PermissionsService,
  ) {}

  @Post()
  @RequirePermissions(Permission.TASK_CREATE)
  async create(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const parsed = createImplementationBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    await this.assertCanImplement(user, parsed.data.provider);

    return this.implementations.createProposal({
      ...parsed.data,
      organizationId: user.activeOrganizationId,
      userId: user.id,
    });
  }

  @Get()
  @RequirePermissions(Permission.TASK_VIEW)
  async list(@CurrentUser() user: RequestUser, @Query('taskId') taskId?: string) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }
    if (!taskId?.trim()) {
      throw new BadRequestException('taskId query parameter is required');
    }

    const { items, pendingProposal } = await this.implementations.listForTask(
      user.activeOrganizationId,
      taskId.trim(),
    );

    if (!pendingProposal) {
      return { items, pendingProposal: null };
    }

    const allowed = await this.permissions.canUseIntegration(
      {
        userId: user.id,
        organizationId: user.activeOrganizationId,
        role: (user.membership?.role ?? 'member') as RoleValue,
      },
      pendingProposal.provider as IntegrationTypeValue,
    );
    return { items, pendingProposal: allowed ? pendingProposal : null };
  }

  private async assertCanImplement(
    user: RequestUser,
    provider?: CodingAgentProvider,
  ): Promise<void> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const context = {
      userId: user.id,
      organizationId,
      role: (user.membership?.role ?? 'member') as RoleValue,
    };

    if (provider) {
      const allowed = await this.permissions.canUseIntegration(
        context,
        provider as IntegrationTypeValue,
      );
      if (!allowed) {
        throw new ForbiddenException(`You do not have access to ${provider}`);
      }
      return;
    }

    const cursor = await this.permissions.canUseIntegration(context, 'cursor');
    const tembo = await this.permissions.canUseIntegration(context, 'tembo');
    if (!cursor && !tembo) {
      throw new ForbiddenException('You do not have access to Cursor or Tembo');
    }
  }
}
