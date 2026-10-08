import {
  Controller,
  Get,
  Post,
  Body,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import { Permission } from '@/identity/permissions/permissions.constants';
import { BillingService } from './billing.service';
import { EntitlementService } from './entitlement.service';
import { DrizzleService } from '@/database/drizzle.service';
import { organization } from '@/database/schema';
import { eq } from 'drizzle-orm';
import {
  createCheckoutSchema,
  createPortalSchema,
  toPublicBillingEntitlement,
  toPublicBillingStatus,
  upgradeRequestSchema,
  type CreateCheckoutDto,
  type CreatePortalDto,
  type UpgradeRequestDto,
} from './billing.types';
import { UpgradeRequestService } from './upgrade-request.service';

@Controller('api/billing')
export class BillingController {
  constructor(
    private readonly billingService: BillingService,
    private readonly entitlementService: EntitlementService,
    private readonly upgradeRequestService: UpgradeRequestService,
    private readonly drizzle: DrizzleService,
  ) {}

  @Post('checkout')
  @RequirePermissions(Permission.ORG_UPDATE)
  async createCheckout(@CurrentUser() user: RequestUser, @Body() body: CreateCheckoutDto) {
    const parsed = createCheckoutSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);

    const [org] = await this.drizzle.db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    if (!org) {
      throw new BadRequestException('Organization not found');
    }

    return this.billingService.createCheckoutSession(
      organizationId,
      user.email,
      org.name,
      parsed.data,
      user.id,
    );
  }

  @Post('portal')
  @RequirePermissions(Permission.ORG_UPDATE)
  async createPortalSession(@CurrentUser() user: RequestUser, @Body() body: CreatePortalDto) {
    const parsed = createPortalSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);
    return this.billingService.createPortalSession(organizationId, {
      returnUrl: parsed.data.returnUrl ?? 'collabute://billing/success',
      targetTier: parsed.data.targetTier,
      billingInterval: parsed.data.billingInterval,
    });
  }

  /**
   * Member-level: lets non-admins ask their workspace admins to upgrade.
   * Notifies every admin/owner via inbox (+ email fan-out), once per day.
   */
  @Post('upgrade-request')
  @RequirePermissions(Permission.ORG_VIEW)
  async requestUpgrade(@CurrentUser() user: RequestUser, @Body() body: UpgradeRequestDto) {
    const parsed = upgradeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = this.requireOrganization(user);
    return this.upgradeRequestService.requestUpgrade(user.id, organizationId, parsed.data);
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    const status = await this.billingService.getStatus(organizationId);
    return toPublicBillingStatus(status);
  }

  @Get('entitlement')
  async getEntitlement(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    const entitlement = await this.entitlementService.getEntitlement(organizationId);
    return toPublicBillingEntitlement(entitlement);
  }

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }
    return organizationId;
  }
}
