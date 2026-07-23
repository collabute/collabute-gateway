import { BadRequestException, Controller, Get } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import type { RequestUser } from '@/identity/session/types';
import { DashboardIntegrationStatusService } from './dashboard-integration-status.service';

@Controller('api/integrations')
export class DashboardIntegrationStatusController {
  constructor(private readonly statuses: DashboardIntegrationStatusService) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async getStatus(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId ?? user.membership?.organizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    return this.statuses.getStatus({
      userId: user.id,
      organizationId,
      role: user.membership?.role ?? 'member',
    });
  }
}
