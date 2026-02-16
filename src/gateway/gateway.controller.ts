import { Controller, All, Req, Res, Inject, Logger, ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { BACKEND_PROXY, type IBackendProxy } from '@/proxy/interfaces/backend-proxy.interface';
import { PermissionsService } from '@/permissions/permissions.service';
import type { RequestUser } from '@/session/types';
import { BillingService } from '@/billing/billing.service';

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);

  constructor(
    @Inject(BACKEND_PROXY)
    private readonly backendProxy: IBackendProxy,
    private readonly permissionsService: PermissionsService,
    private readonly billingService: BillingService,
  ) {}

  private isSubscriptionExemptPath(path: string): boolean {
    return (
      /^\/api\/auth(?:\/|$)/i.test(path) ||
      /^\/api\/billing\/(status|checkout|portal)$/i.test(path) ||
      /^\/api\/webhooks\/stripe(?:\/|$)/i.test(path) ||
      /^\/api\/health(?:\/|$)/i.test(path) ||
      /^\/api\/google-oauth\/callback(?:\/|$)/i.test(path)
    );
  }

  @All('*')
  async handleRequest(@Req() request: Request, @Res() response: Response): Promise<void> {
    const requestId = (request.headers['x-request-id'] as string) || uuidv4();
    const user = request.user as RequestUser | undefined;
    const hasInternalAuth = Boolean(request.headers['x-internal-key']);

    if (user && user.activeOrganizationId && !hasInternalAuth) {
      const isExempt = this.isSubscriptionExemptPath(request.path);
      if (!isExempt) {
        const billing = await this.billingService.getStatus(user.activeOrganizationId);
        if (!billing.subscribed) {
          throw new ForbiddenException(
            'Active subscription required. Start your 30-day free trial or update billing to continue.',
          );
        }
      }
    }

    // Check canUseIntegration for Linear routes proxied to task service
    if (user && /^\/api\/linear\/(teams|team-members|sync-users)/i.test(request.path)) {
      const organizationId = user.activeOrganizationId;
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

    // Check canUseIntegration for Slack status/config routes proxied to communication service
    if (user && /^\/api\/slack\/(status|channels|suggestions)/i.test(request.path)) {
      const organizationId = user.activeOrganizationId;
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

    await this.backendProxy.proxyRequest({
      request,
      response,
      requestId,
      userId: user?.id,
      organizationId: user?.activeOrganizationId ?? undefined,
      userEmail: user?.email,
      userName: user?.name ?? undefined,
      userRole: user?.membership?.role,
      userPermissions: user?.permissions ? [...user.permissions].join(',') : undefined,
    });
  }
}
