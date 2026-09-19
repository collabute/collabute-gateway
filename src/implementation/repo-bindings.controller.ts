import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { RepoBindingsService } from './repo-bindings.service';
import {
  createRepoBindingBodySchema,
  updateRepoBindingBodySchema,
} from './repo-bindings.types';

@Controller('api/repo-bindings')
export class RepoBindingsController {
  constructor(private readonly repoBindings: RepoBindingsService) {}

  @Get()
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async list(@CurrentUser() user: RequestUser) {
    return this.repoBindings.list(this.requireOrganization(user));
  }

  @Get('resolve')
  @RequirePermissions(Permission.TASK_VIEW)
  async resolve(
    @CurrentUser() user: RequestUser,
    @Query('taskId') taskId?: string,
    @Query('repo') repo?: string,
  ) {
    if (!taskId?.trim()) {
      throw new BadRequestException('taskId query parameter is required');
    }
    return this.repoBindings.resolveForTask(
      this.requireOrganization(user),
      taskId.trim(),
      repo?.trim() || undefined,
    );
  }

  @Get(':id')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getById(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    if (!id.trim()) {
      throw new BadRequestException('id is required');
    }
    return this.repoBindings.getById(this.requireOrganization(user), id.trim());
  }

  @Post()
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async create(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = createRepoBindingBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    return this.repoBindings.create(this.requireOrganization(user), parsed.data);
  }

  @Patch(':id')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async update(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    if (!id.trim()) {
      throw new BadRequestException('id is required');
    }
    const parsed = updateRepoBindingBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }
    return this.repoBindings.update(this.requireOrganization(user), id.trim(), parsed.data);
  }

  @Delete(':id')
  @RequirePermissions(Permission.INTEGRATION_CONFIGURE)
  async remove(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    if (!id.trim()) {
      throw new BadRequestException('id is required');
    }
    return this.repoBindings.remove(this.requireOrganization(user), id.trim());
  }

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }
    return organizationId;
  }
}
