import { Controller, All, Req, Res, Inject, Logger, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { BACKEND_PROXY, type IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { IntegrationType } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';
import { EntitlementService } from '@/commerce/billing/entitlement.service';

const truthy = new Set(['1', 'true', 'yes', 'on']);

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);

  constructor(
    @Inject(BACKEND_PROXY)
    private readonly backendProxy: IBackendProxy,
    private readonly permissionsService: PermissionsService,
    private readonly entitlementService: EntitlementService,
  ) {}

  private isSubscriptionExemptPath(path: string): boolean {
    return (
      /^\/api\/auth(?:\/|$)/i.test(path) ||
      /^\/api\/billing\/(status|checkout|portal|entitlement|upgrade-request)$/i.test(path) ||
      /^\/api\/webhooks\/stripe(?:\/|$)/i.test(path) ||
      /^\/api\/health(?:\/|$)/i.test(path) ||
      /^\/api\/google-oauth\/callback(?:\/|$)/i.test(path)
    );
  }

  private isPremiumPath(path: string): boolean {
    return (
      /^\/api\/linear(?:\/|$)/i.test(path) ||
      /^\/api\/jira(?:\/|$)/i.test(path) ||
      /^\/api\/slack(?:\/|$)/i.test(path) ||
      /^\/api\/teams(?:\/|$)/i.test(path) ||
      /^\/api\/imessage(?:\/|$)/i.test(path) ||
      /^\/api\/vercel(?:\/|$)/i.test(path) ||
      /^\/api\/external-tasks(?:\/|$)/i.test(path) ||
      /^\/api\/tasks(?:\/|$)/i.test(path) ||
      /^\/api\/suggestions(?:\/|$)/i.test(path)
    );
  }

  private isMeetingUsagePath(method: string, path: string): boolean {
    if (method !== 'POST') return false;
    return /^\/api\/meetings\/quick-start$/i.test(path) || /^\/api\/meetings$/i.test(path);
  }

  private isSubscriptionEnforcementDisabled(): boolean {
    const value = process.env.DISABLE_SUBSCRIPTION_ENFORCEMENT;
    if (!value) return false;
    return truthy.has(value.trim().toLowerCase());
  }

  private isAiUsagePath(method: string, path: string): boolean {
    if (method !== 'POST' && method !== 'PATCH') return false;
    return (
      (method === 'POST' &&
        (/^\/api\/chat\/stream$/i.test(path) ||
          /^\/api\/meetings\/[^/]+\/qa\/stream$/i.test(path) ||
          /^\/api\/tasks\/([^/]+\/)?ai\/stream$/i.test(path) ||
          /^\/api\/suggestions\/generate$/i.test(path))) ||
      (method === 'PATCH' && /^\/api\/suggestions\/[^/]+(?:\/modify)?$/i.test(path))
    );
  }

  private throwSubscriptionForbidden(code: string, message: string): never {
    throw new ForbiddenException({ code, message });
  }

  @All('*')
  async handleRequest(@Req() request: Request, @Res() response: Response): Promise<void> {
    const requestId = (request.headers['x-request-id'] as string) || randomUUID();
    const user = request.user as RequestUser | undefined;
    const hasInternalAuth = Boolean(request.headers['x-internal-key']);

    const method = request.method.toUpperCase();
    const path = request.path;

    let organizationId: string | null = null;
    if (user?.activeOrganizationId) {
      organizationId = user.activeOrganizationId;
    }

    let entitlement: Awaited<ReturnType<EntitlementService['getEntitlement']>> | null = null;

    const subscriptionEnforcementDisabled = this.isSubscriptionEnforcementDisabled();

    if (user && organizationId && !hasInternalAuth && !subscriptionEnforcementDisabled) {
      const isExempt = this.isSubscriptionExemptPath(path);
      const isPremiumPath = this.isPremiumPath(path);
      const isMeetingUsagePath = this.isMeetingUsagePath(method, path);
      const isAiUsagePath = this.isAiUsagePath(method, path);
      const requiresEntitlement = isPremiumPath || isMeetingUsagePath || isAiUsagePath;

      if (!isExempt && requiresEntitlement) {
        entitlement = await this.entitlementService.getEntitlement(organizationId);

        if (isPremiumPath && !entitlement.gates.canUsePremiumIntegrations) {
          this.throwSubscriptionForbidden(
            entitlement.gates.reason ?? 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN',
            entitlement.gates.reason === 'PAST_DUE'
              ? 'Your workspace billing is past due. Update payment to keep using premium integrations.'
              : 'This feature requires a paid plan. Upgrade to Teams to continue.',
          );
        }

        if (isMeetingUsagePath && !entitlement.gates.canRecord) {
          this.throwSubscriptionForbidden(
            entitlement.gates.reason ?? 'FREE_QUOTA_EXCEEDED',
            entitlement.gates.reason === 'BUSINESSES_PLAN_REQUIRED'
              ? 'Recording is locked until your workspace upgrades to Businesses.'
              : entitlement.gates.reason === 'TEAMS_PLAN_REQUIRED'
                ? 'Recording is locked until your workspace upgrades to Teams.'
                : entitlement.gates.reason === 'PAST_DUE'
                  ? 'Recording is locked until your billing payment is updated.'
                  : 'Recording is locked until your workspace upgrades from Free.',
          );
        }

        if (isAiUsagePath && !entitlement.gates.canUseAI) {
          this.throwSubscriptionForbidden(
            entitlement.gates.reason ?? 'FREE_QUOTA_EXCEEDED',
            entitlement.gates.reason === 'BUSINESSES_PLAN_REQUIRED'
              ? 'AI actions are locked until your workspace upgrades to Businesses.'
              : entitlement.gates.reason === 'TEAMS_PLAN_REQUIRED'
                ? 'AI actions are locked until your workspace upgrades to Teams.'
                : entitlement.gates.reason === 'PAST_DUE'
                  ? 'AI actions are locked until your billing payment is updated.'
                  : 'AI actions are locked until your workspace upgrades from Free.',
          );
        }
      }
    }

    // Check canUseIntegration for Linear routes proxied to task service
    if (user && /^\/api\/linear\/(teams|team-members|sync-users)/i.test(path)) {
      if (organizationId) {
        const canUse = await this.permissionsService.canUseIntegration(
          {
            userId: user.id,
            organizationId,
            role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
          },
          'linear',
        );
        if (!canUse) {
          throw new ForbiddenException('You do not have access to the Linear integration');
        }
      }
    }

    // Check canUseIntegration for Slack routes proxied to communication service
    if (user && /^\/api\/slack(?:\/|$)/i.test(path)) {
      if (organizationId) {
        const canUse = await this.permissionsService.canUseIntegration(
          {
            userId: user.id,
            organizationId,
            role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
          },
          'slack',
        );
        if (!canUse) {
          throw new ForbiddenException('You do not have access to the Slack integration');
        }
      }
    }

    // Check canUseIntegration for Microsoft Teams routes proxied to communication service
    if (user && /^\/api\/teams(?:\/|$)/i.test(path)) {
      if (organizationId) {
        const canUse = await this.permissionsService.canUseIntegration(
          {
            userId: user.id,
            organizationId,
            role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
          },
          'microsoft_teams',
        );
        if (!canUse) {
          throw new ForbiddenException('You do not have access to the Microsoft Teams integration');
        }
      }
    }

    // Check canUseIntegration for iMessage Agent routes proxied to communication service
    if (user && /^\/api\/imessage(?:\/|$)/i.test(path)) {
      if (organizationId) {
        const canUse = await this.permissionsService.canUseIntegration(
          {
            userId: user.id,
            organizationId,
            role: (user.membership?.role ?? 'member') as 'member' | 'admin' | 'owner',
          },
          IntegrationType.IMESSAGE,
        );
        if (!canUse) {
          throw new ForbiddenException('You do not have access to the iMessage integration');
        }
      }
    }

    await this.backendProxy.proxyRequest({
      request,
      response,
      requestId,
      userId: user?.id,
      organizationId: organizationId ?? undefined,
      userEmail: user?.email,
      userName: user?.name ?? undefined,
      userRole: user?.membership?.role,
      userPermissions: user?.permissions ? [...user.permissions].join(',') : undefined,
      captureSurface: user?.captureSession?.surface ?? (user ? 'LEGACY' : undefined),
      captureClientSessionId: user?.captureSession?.clientSessionId ?? undefined,
      captureInstallationIdSha256: user?.captureSession?.installationIdSha256 ?? undefined,
      captureMembershipId: user?.captureSession?.membershipId ?? undefined,
      captureProvenanceVersion: user?.captureSession?.version ?? undefined,
      captureProvenanceExpiresAt: user?.captureSession?.expiresAt?.getTime() ?? undefined,
      verifiedSessionExpiresAt: user?.verifiedSessionExpiresAt?.getTime(),
    });

    if (!organizationId || hasInternalAuth || subscriptionEnforcementDisabled) {
      return;
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      return;
    }

    try {
      if (this.isMeetingUsagePath(method, path)) {
        await this.entitlementService.incrementMeetingsUsed(organizationId);
      } else if (this.isAiUsagePath(method, path)) {
        await this.entitlementService.incrementAiActionsUsed(organizationId);
      }
    } catch (error) {
      this.logger.warn(`Failed to update usage counters for ${organizationId}: ${String(error)}`);
    }
  }
}
