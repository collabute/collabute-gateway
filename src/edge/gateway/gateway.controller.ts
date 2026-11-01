import {
  Controller,
  All,
  Req,
  Res,
  Inject,
  Logger,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { BACKEND_PROXY, type IBackendProxy } from '@/edge/proxy/interfaces/backend-proxy.interface';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import { IntegrationType } from '@/identity/permissions/permissions.constants';
import type { RequestUser } from '@/identity/session/types';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import { ConfigService } from '@/core/config/config.service';
import { isBillingV2Enabled } from '@/commerce/billing/billing.types';
import {
  estimateVoiceTurnSeconds,
  personalGateDenial,
  type PersonalGate,
} from '@/commerce/billing/personal-entitlement';
import {
  assertCanUseIntegration,
  hasInternalAuthHeader,
  isSubscriptionEnforcementDisabled,
  premiumIntegrationForbidden,
} from './integration-access';

@Controller()
export class GatewayController {
  private readonly logger = new Logger(GatewayController.name);

  constructor(
    @Inject(BACKEND_PROXY)
    private readonly backendProxy: IBackendProxy,
    private readonly permissionsService: PermissionsService,
    private readonly entitlementService: EntitlementService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * iMessage is served by ImessageController. Anything under /api/imessage that
   * reaches the catch-all (an unknown subpath, a wrong method, or the bare
   * prefix) must not be forwarded to the default backend.
   */
  private isGatewayOwnedPath(path: string): boolean {
    return /^\/api\/imessage(?:\/|$)/i.test(path);
  }

  /**
   * The meeting bot (Recall notetaker) is retired: capture happens on-device in
   * the desktop app. Unmatched paths default to the meeting service, so the old
   * bot API and Recall webhook are refused here instead of being forwarded. The
   * desktop still binds browser speaker sessions to its local recordings.
   */
  private isRetiredMeetingBotPath(path: string): boolean {
    if (/^\/api\/meeting-capture\/browser\/speaker-sessions(?:\/|$)/i.test(path)) return false;
    return /^\/api\/(?:meeting-capture|capture)(?:\/|$)/i.test(path);
  }

  private isSubscriptionExemptPath(path: string): boolean {
    return (
      /^\/api\/auth(?:\/|$)/i.test(path) ||
      /^\/api\/billing\/(status|checkout|credits\/checkout|portal|entitlement|upgrade-request)$/i.test(
        path,
      ) ||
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

  /** Obvee voice routes (personal plans): need Pro or higher and Obvee minutes left. */
  private isObveePath(method: string, path: string, body: unknown): boolean {
    if (method !== 'POST') return false;
    if (/^\/api\/chat\/voice-(turn|decision)$/i.test(path)) return true;
    return /^\/api\/agent-jobs$/i.test(path) && isVoiceStartedJob(body);
  }

  private isVoiceTurnPath(method: string, path: string): boolean {
    return method === 'POST' && /^\/api\/chat\/voice-turn$/i.test(path);
  }

  /** Personal plans (BILLING_V2): gate by the signed-in user's own plan. */
  private async enforcePersonalGates(
    userId: string,
    method: string,
    path: string,
    body: unknown,
  ): Promise<void> {
    if (this.isSubscriptionExemptPath(path)) return;

    const gates: PersonalGate[] = [];
    if (this.isPremiumPath(path)) gates.push('canUsePremiumIntegrations');
    if (this.isMeetingUsagePath(method, path)) gates.push('canTranscribeMeetings');
    if (this.isAiUsagePath(method, path)) gates.push('canUseAI');
    if (this.isObveePath(method, path, body)) gates.push('canUseObvee');
    if (gates.length === 0) return;

    const entitlement = await this.entitlementService.getUserEntitlement(userId);
    for (const gate of gates) {
      const denial = personalGateDenial(entitlement, gate);
      if (denial) throw new HttpException(denial.body, denial.status);
    }
  }

  /** Counts usage after a successful personal-plan request. */
  private async recordPersonalUsage(
    request: Request,
    userId: string,
    method: string,
    path: string,
  ): Promise<void> {
    if (this.isMeetingUsagePath(method, path)) {
      await this.entitlementService.incrementUserMeetingsUsed(userId);
    } else if (this.isAiUsagePath(method, path)) {
      await this.entitlementService.incrementUserAiActionsUsed(userId);
    } else if (this.isVoiceTurnPath(method, path)) {
      await this.entitlementService.recordObveeUsage(
        userId,
        voiceTurnEventKey(request, userId),
        estimateVoiceTurnSeconds(request.body),
        'voice_turn',
      );
    }
  }

  private throwSubscriptionForbidden(code: string, message: string): never {
    throw new ForbiddenException({ code, message });
  }

  @All('*')
  async handleRequest(@Req() request: Request, @Res() response: Response): Promise<void> {
    const requestId = (request.headers['x-request-id'] as string) || randomUUID();
    const user = request.user as RequestUser | undefined;
    const hasInternalAuth = hasInternalAuthHeader(
      request,
      this.configService.get('INTERNAL_SERVICE_KEY'),
    );

    const method = request.method.toUpperCase();
    const path = request.path;

    if (this.isGatewayOwnedPath(path) || this.isRetiredMeetingBotPath(path)) {
      throw new NotFoundException(`Cannot ${method} ${path}`);
    }

    let organizationId: string | null = null;
    if (user?.activeOrganizationId) {
      organizationId = user.activeOrganizationId;
    }

    let entitlement: Awaited<ReturnType<EntitlementService['getEntitlement']>> | null = null;

    const subscriptionEnforcementDisabled = isSubscriptionEnforcementDisabled();
    const personalBilling = isBillingV2Enabled();

    if (personalBilling) {
      if (user && !hasInternalAuth && !subscriptionEnforcementDisabled) {
        await this.enforcePersonalGates(user.id, method, path, request.body);
      }
    } else if (user && organizationId && !hasInternalAuth && !subscriptionEnforcementDisabled) {
      const isExempt = this.isSubscriptionExemptPath(path);
      const isPremiumPath = this.isPremiumPath(path);
      const isMeetingUsagePath = this.isMeetingUsagePath(method, path);
      const isAiUsagePath = this.isAiUsagePath(method, path);
      const requiresEntitlement = isPremiumPath || isMeetingUsagePath || isAiUsagePath;

      if (!isExempt && requiresEntitlement) {
        entitlement = await this.entitlementService.getEntitlement(organizationId);

        if (isPremiumPath && !entitlement.gates.canUsePremiumIntegrations) {
          throw premiumIntegrationForbidden(entitlement.gates.reason);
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
    if (user && organizationId && /^\/api\/linear\/(teams|team-members|sync-users)/i.test(path)) {
      await assertCanUseIntegration(
        this.permissionsService,
        user,
        organizationId,
        IntegrationType.LINEAR,
        'Linear',
      );
    }

    // Check canUseIntegration for Slack routes proxied to communication service
    if (user && organizationId && /^\/api\/slack(?:\/|$)/i.test(path)) {
      await assertCanUseIntegration(
        this.permissionsService,
        user,
        organizationId,
        IntegrationType.SLACK,
        'Slack',
      );
    }

    // Check canUseIntegration for Microsoft Teams routes proxied to communication service
    if (user && organizationId && /^\/api\/teams(?:\/|$)/i.test(path)) {
      await assertCanUseIntegration(
        this.permissionsService,
        user,
        organizationId,
        IntegrationType.MICROSOFT_TEAMS,
        'Microsoft Teams',
      );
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

    if (personalBilling) {
      if (!user || hasInternalAuth || subscriptionEnforcementDisabled) return;
      if (response.statusCode < 200 || response.statusCode >= 300) return;
      try {
        await this.recordPersonalUsage(request, user.id, method, path);
      } catch (error) {
        this.logger.warn(`Failed to record usage for user ${user.id}: ${String(error)}`);
      }
      return;
    }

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

/** A POST /api/agent-jobs body that says the job was started by voice. */
function isVoiceStartedJob(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const record = body as Record<string, unknown>;
  return (
    record.voice === true ||
    [record.source, record.origin, record.startedBy, record.trigger].some(
      (value) => typeof value === 'string' && value.toLowerCase() === 'voice',
    )
  );
}

/**
 * Idempotency key for metering a voice turn: the client's request id, or a
 * hash of the user and body so a retried turn is only counted once.
 */
function voiceTurnEventKey(request: Request, userId: string): string {
  const header = request.headers['x-request-id'];
  if (typeof header === 'string' && header.trim().length > 0) {
    return `voice_turn:${header.trim().slice(0, 200)}`;
  }
  const digest = createHash('sha256')
    .update(userId)
    .update('\n')
    .update(JSON.stringify(request.body ?? null))
    .digest('hex');
  return `voice_turn:sha256:${digest}`;
}
