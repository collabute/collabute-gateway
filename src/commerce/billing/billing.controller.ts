import {
  Controller,
  Get,
  Post,
  Body,
  ForbiddenException,
  BadRequestException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { RequirePermissions } from '@/identity/permissions/permissions.guard';
import {
  Permission,
  roleHasPermission,
  type PermissionValue,
  type RoleValue,
} from '@/identity/permissions/permissions.constants';
import { BillingService } from './billing.service';
import { EntitlementService } from './entitlement.service';
import { DrizzleService } from '@/database/drizzle.service';
import { organization } from '@/database/schema';
import { eq } from 'drizzle-orm';
import {
  createCheckoutSchema,
  createObveeCreditsCheckoutSchema,
  createPersonalCheckoutSchema,
  createPersonalPortalSchema,
  createPortalSchema,
  isBillingV2Enabled,
  toPublicBillingEntitlement,
  toPublicBillingStatus,
  upgradeRequestSchema,
  type CreateCheckoutDto,
  type CreatePortalDto,
  type UpgradeRequestDto,
} from './billing.types';
import { UpgradeRequestService } from './upgrade-request.service';
import { PersonalBillingService } from './personal-billing.service';

@Controller('api/billing')
export class BillingController {
  constructor(
    private readonly billingService: BillingService,
    private readonly entitlementService: EntitlementService,
    private readonly upgradeRequestService: UpgradeRequestService,
    private readonly drizzle: DrizzleService,
    @Optional() private readonly personalBilling?: PersonalBillingService,
  ) {}

  /** Personal plans (BILLING_V2) when the flag is on; null otherwise. */
  private personal(): PersonalBillingService | null {
    return isBillingV2Enabled() && this.personalBilling ? this.personalBilling : null;
  }

  @Post('checkout')
  async createCheckout(@CurrentUser() user: RequestUser, @Body() body: CreateCheckoutDto) {
    const personal = this.personal();
    if (personal) {
      const parsedPersonal = createPersonalCheckoutSchema.safeParse(body);
      if (!parsedPersonal.success) throw new BadRequestException(parsedPersonal.error.errors);
      return personal.createCheckoutSession(user, parsedPersonal.data);
    }

    this.requireOrgPermission(user, Permission.ORG_UPDATE);
    const parsed = createCheckoutSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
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
    );
  }

  /** Personal plans only: one-time Obvee credit packs (10 minutes each). */
  @Post('credits/checkout')
  async createCreditsCheckout(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const personal = this.personal();
    if (!personal) throw new NotFoundException();
    const parsed = createObveeCreditsCheckoutSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.errors);
    return personal.createCreditsCheckoutSession(user, parsed.data);
  }

  @Post('portal')
  async createPortalSession(@CurrentUser() user: RequestUser, @Body() body: CreatePortalDto) {
    const personal = this.personal();
    if (personal) {
      const parsedPersonal = createPersonalPortalSchema.safeParse(body);
      if (!parsedPersonal.success) throw new BadRequestException(parsedPersonal.error.errors);
      return personal.createPortalSession(user, parsedPersonal.data);
    }

    this.requireOrgPermission(user, Permission.ORG_UPDATE);
    const parsed = createPortalSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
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
    // Personal plans: everyone upgrades their own plan, nobody asks an admin.
    if (this.personal()) throw new NotFoundException();
    const parsed = upgradeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const organizationId = this.requireOrganization(user);
    return this.upgradeRequestService.requestUpgrade(user.id, organizationId, parsed.data);
  }

  @Get('status')
  async getStatus(@CurrentUser() user: RequestUser) {
    if (this.personal()) return this.entitlementService.getUserEntitlement(user.id);
    const organizationId = this.requireOrganization(user);
    const status = await this.billingService.getStatus(organizationId);
    return toPublicBillingStatus(status);
  }

  @Get('entitlement')
  async getEntitlement(@CurrentUser() user: RequestUser) {
    if (this.personal()) return this.entitlementService.getUserEntitlement(user.id);
    const organizationId = this.requireOrganization(user);
    const entitlement = await this.entitlementService.getEntitlement(organizationId);
    return toPublicBillingEntitlement(entitlement);
  }

  /**
   * Same checks as `@RequirePermissions` (organization billing needs an admin);
   * done inline because personal billing on the same routes needs none.
   */
  private requireOrgPermission(user: RequestUser, permission: PermissionValue): void {
    const role = user.membership?.role as RoleValue | undefined;
    if (!role) {
      throw new ForbiddenException('User has no organization membership');
    }
    if (!roleHasPermission(role, permission)) {
      throw new ForbiddenException(`Missing required permissions: ${permission}`);
    }
  }

  private requireOrganization(user: RequestUser): string {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization membership required');
    }
    return organizationId;
  }
}
