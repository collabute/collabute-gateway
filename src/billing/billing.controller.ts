import {
  Controller,
  Get,
  Post,
  Body,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { RequirePermissions } from '@/permissions/permissions.guard';
import { Permission } from '@/permissions/permissions.constants';
import { BillingService } from './billing.service';
import { EntitlementService } from './entitlement.service';
import { DrizzleService } from '@/database/drizzle.service';
import { organization } from '@/database/schema';
import { eq } from 'drizzle-orm';

@Controller('api/billing')
export class BillingController {
  constructor(
    private readonly billingService: BillingService,
    private readonly entitlementService: EntitlementService,
    private readonly drizzle: DrizzleService,
  ) {}

  @Post('checkout')
  @RequirePermissions(Permission.ORG_UPDATE)
  async createCheckout(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);

    const [org] = await this.drizzle.db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1);

    if (!org) {
      throw new BadRequestException('Organization not found');
    }

    return this.billingService.createCheckoutSession(organizationId, user.email, org.name);
  }

  @Post('portal')
  @RequirePermissions(Permission.ORG_UPDATE)
  async createPortalSession(
    @CurrentUser() user: RequestUser,
    @Body() body: { returnUrl?: string },
  ) {
    const organizationId = this.requireOrganization(user);
    const returnUrl = body.returnUrl ?? 'collabute://billing/success';
    return this.billingService.createPortalSession(organizationId, returnUrl);
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.billingService.getStatus(organizationId);
  }

  @Get('entitlement')
  async getEntitlement(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.entitlementService.getEntitlement(organizationId);
  }

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }
    return organizationId;
  }
}
