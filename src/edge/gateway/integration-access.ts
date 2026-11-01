import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { ConfigService } from '@/core/config/config.service';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { isBillingV2Enabled, type BillingEntitlement } from '@/commerce/billing/billing.types';
import { assertPersonalGate } from '@/commerce/billing/personal-entitlement';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { IntegrationTypeValue, RoleValue } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';

/**
 * Plan and integration-access checks for premium integration routes. The
 * catch-all proxy (GatewayController) and integration controllers served by the
 * gateway itself both use these, so a route keeps the same gate when it moves
 * out of a backend service.
 */

const truthy = new Set(['1', 'true', 'yes', 'on']);

export function isSubscriptionEnforcementDisabled(): boolean {
  const value = process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
  if (!value) return false;
  return truthy.has(value.trim().toLowerCase());
}

/**
 * Constant-time check of a caller-supplied key against INTERNAL_SERVICE_KEY.
 * An unset expected key, a missing or repeated header, or a key of a different
 * length is never internal.
 */
export function isValidInternalKey(
  provided: string | string[] | undefined,
  expectedKey: string | undefined,
): boolean {
  if (!expectedKey || typeof provided !== 'string' || provided.length === 0) return false;
  const expected = Buffer.from(expectedKey);
  const actual = Buffer.from(provided);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * True only when `x-internal-key` matches INTERNAL_SERVICE_KEY. Presence of the
 * header alone grants nothing: callers use this to skip paid-plan checks.
 */
export function hasInternalAuthHeader(request: Request, expectedKey: string | undefined): boolean {
  return isValidInternalKey(request.headers['x-internal-key'], expectedKey);
}

export function premiumIntegrationForbidden(
  reason: BillingEntitlement['gates']['reason'],
): ForbiddenException {
  return new ForbiddenException({
    code: reason ?? 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN',
    message:
      reason === 'PAST_DUE'
        ? 'Your workspace billing is past due. Update payment to keep using premium integrations.'
        : 'This feature requires a paid plan. Upgrade to Teams to continue.',
  });
}

export async function assertCanUseIntegration(
  permissionsService: PermissionsService,
  user: RequestUser,
  organizationId: string,
  integrationType: IntegrationTypeValue,
  displayName: string,
): Promise<void> {
  const canUse = await permissionsService.canUseIntegration(
    {
      userId: user.id,
      organizationId,
      role: (user.membership?.role ?? 'member') as RoleValue,
    },
    integrationType,
  );
  if (!canUse) {
    throw new ForbiddenException(`You do not have access to the ${displayName} integration`);
  }
}

const PREMIUM_INTEGRATION_KEY = 'premium_integration';

interface PremiumIntegrationMetadata {
  displayName: string;
  integrationType: IntegrationTypeValue;
}

/**
 * Gate a gateway-served premium integration route the way the proxy gates the
 * premium paths it forwards: a paid plan (skipped for internal-key calls and
 * when DISABLE_SUBSCRIPTION_ENFORCEMENT is set), then `canUseIntegration`.
 */
@Injectable()
export class PremiumIntegrationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlementService: EntitlementService,
    private readonly permissionsService: PermissionsService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metadata = this.reflector.getAllAndOverride<PremiumIntegrationMetadata | undefined>(
      PREMIUM_INTEGRATION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!metadata) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const user = request.user as RequestUser | undefined;
    const organizationId = user?.activeOrganizationId ?? null;
    if (!user || !organizationId) return true;

    const internal = hasInternalAuthHeader(request, this.configService.get('INTERNAL_SERVICE_KEY'));
    if (!internal && !isSubscriptionEnforcementDisabled() && isBillingV2Enabled()) {
      assertPersonalGate(
        await this.entitlementService.getUserEntitlement(user.id),
        'canUsePremiumIntegrations',
      );
    } else if (!internal && !isSubscriptionEnforcementDisabled()) {
      const entitlement = await this.entitlementService.getEntitlement(organizationId);
      if (!entitlement.gates.canUsePremiumIntegrations) {
        throw premiumIntegrationForbidden(entitlement.gates.reason);
      }
    }

    await assertCanUseIntegration(
      this.permissionsService,
      user,
      organizationId,
      metadata.integrationType,
      metadata.displayName,
    );
    return true;
  }
}

export function RequirePremiumIntegration(
  integrationType: IntegrationTypeValue,
  displayName: string,
) {
  return applyDecorators(
    SetMetadata(PREMIUM_INTEGRATION_KEY, {
      displayName,
      integrationType,
    } satisfies PremiumIntegrationMetadata),
    UseGuards(PremiumIntegrationGuard),
  );
}
