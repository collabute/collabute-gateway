import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { IntegrationType, Permission } from '@/identity/permissions/permissions.constants';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import { GranolaService } from './granola.service';
import { GranolaConnectSchema, GranolaPreviewCsvSchema } from './granola.types';

/**
 * Granola keys are personal, so every route is scoped to the calling user.
 * Imports write org-wide company brain, so they also require the AI gate.
 */
@Controller('api/granola')
export class GranolaController {
  constructor(
    private readonly granola: GranolaService,
    private readonly permissions: PermissionsService,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get('status')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async status(@CurrentUser() user: RequestUser) {
    const organizationId = await this.requireAccess(user);
    return this.granola.getStatus(organizationId, user.id);
  }

  @Post('connect')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async connect(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const organizationId = await this.requireAccess(user);
    const parsed = GranolaConnectSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.errors);
    const status = await this.granola.connect(organizationId, user.id, parsed.data.apiKey);
    await this.logActivity(user, organizationId, 'integration:connected');
    return status;
  }

  @Delete('connect')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async disconnect(@CurrentUser() user: RequestUser) {
    const organizationId = await this.requireAccess(user);
    const result = await this.granola.disconnect(organizationId, user.id);
    await this.logActivity(user, organizationId, 'integration:disconnected');
    return result;
  }

  @Post('import/preview')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async previewFromApi(@CurrentUser() user: RequestUser) {
    const organizationId = await this.requireImportAccess(user);
    return this.granola.previewFromApi(organizationId, user.id);
  }

  @Post('import/preview-csv')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async previewFromCsv(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const organizationId = await this.requireImportAccess(user);
    const parsed = GranolaPreviewCsvSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.errors);
    return this.granola.previewFromCsv(organizationId, user.id, parsed.data.csv);
  }

  @Post('import/:jobId/start')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async start(@CurrentUser() user: RequestUser, @Param('jobId') jobId: string) {
    const organizationId = await this.requireImportAccess(user);
    return this.granola.startJob(organizationId, user.id, jobId);
  }

  @Get('import/:jobId')
  @RequirePermissions(Permission.INTEGRATION_VIEW)
  async job(@CurrentUser() user: RequestUser, @Param('jobId') jobId: string) {
    const organizationId = await this.requireAccess(user);
    return this.granola.getJob(organizationId, user.id, jobId);
  }

  private async requireAccess(user: RequestUser): Promise<string> {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) throw new BadRequestException('User must belong to an organization');
    const canUse = await this.permissions.canUseIntegration(
      { userId: user.id, organizationId, role: this.userRole(user) },
      IntegrationType.GRANOLA,
    );
    if (!canUse) throw new ForbiddenException('You do not have access to the Granola integration');
    return organizationId;
  }

  private async requireImportAccess(user: RequestUser): Promise<string> {
    const organizationId = await this.requireAccess(user);
    if (isBillingV2Enabled()) {
      assertPersonalGate(await this.entitlements.getUserEntitlement(user.id), 'canUseAI');
      return organizationId;
    }
    const entitlement = await this.entitlements.getEntitlement(organizationId);
    if (!entitlement.gates.canUseAI) {
      throw new ForbiddenException({
        code: entitlement.gates.reason ?? 'AI_ACCESS_DENIED',
        message: 'Company brain imports are not available for this workspace.',
      });
    }
    return organizationId;
  }

  private async logActivity(
    user: RequestUser,
    organizationId: string,
    action: 'integration:connected' | 'integration:disconnected',
  ): Promise<void> {
    await this.permissions.logActivity(
      { userId: user.id, organizationId, role: this.userRole(user) },
      {
        action,
        resourceType: 'integration',
        metadata: { integrationType: IntegrationType.GRANOLA },
      },
    );
  }

  private userRole(user: RequestUser): 'member' | 'pm' | 'admin' | 'owner' {
    return (user.membership?.role ?? 'member') as 'member' | 'pm' | 'admin' | 'owner';
  }
}
