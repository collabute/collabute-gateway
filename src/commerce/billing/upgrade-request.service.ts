import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { member, user } from '@/database/schema';
import { BillingService } from './billing.service';
import { compareBillingTiers, type BillingTier } from './billing.types';
import { UpgradeRequestDeliveryStore } from './upgrade-request-delivery.store';

export interface UpgradeRequestResult {
  requested: boolean;
  alreadyRequested: boolean;
  notifiedAdmins: number;
}

const TIER_LABELS: Record<BillingTier, string> = {
  free: 'Starter',
  small_teams: 'Teams',
  big_teams: 'Businesses',
};

@Injectable()
export class UpgradeRequestService {
  private readonly logger = new Logger(UpgradeRequestService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly billingService: BillingService,
    private readonly configService: ConfigService,
    private readonly deliveryStore: UpgradeRequestDeliveryStore,
  ) {}

  async requestUpgrade(
    requesterId: string,
    organizationId: string,
    input: { targetTier: BillingTier; feature?: string },
  ): Promise<UpgradeRequestResult> {
    const billingStatus = await this.billingService.getStatus(organizationId);
    if (compareBillingTiers(input.targetTier, billingStatus.currentTier) <= 0) {
      throw new BadRequestException('Requested tier must be above the current workspace tier');
    }

    const { request, isNew } = await this.deliveryStore.claimDailyRequest({
      organizationId,
      requesterId,
      cooldownBucket: startOfUtcDay(new Date()),
      targetTier: input.targetTier,
      feature: input.feature,
    });

    const [requester] = await this.drizzle.db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, requesterId))
      .limit(1);

    const admins = await this.drizzle.db
      .select({ userId: member.userId })
      .from(member)
      .where(
        and(eq(member.organizationId, organizationId), inArray(member.role, ['admin', 'owner'])),
      );

    const recipients = [
      ...new Set(admins.map((admin) => admin.userId).filter((userId) => userId !== requesterId)),
    ];
    await this.deliveryStore.ensureRecipients(request.id, recipients);

    const before = await this.deliveryStore.getSummary(request.id);
    const outstandingBefore = before.pending + before.processing + before.failed;
    if (!isNew && outstandingBefore === 0) {
      return { requested: false, alreadyRequested: true, notifiedAdmins: 0 };
    }

    const requesterLabel = requester?.name || requester?.email || 'A teammate';
    const tierLabel = TIER_LABELS[request.targetTier];
    const featureSuffix = request.feature ? ` to use ${request.feature}` : '';
    const actionUrl = this.billingSettingsUrl();

    const summary = await this.deliveryStore.resumeDeliveries(request.id, (userId) => ({
      userId,
      organizationId,
      type: 'UPGRADE_REQUESTED',
      title: `${requesterLabel} requested a plan upgrade`,
      description: `${requesterLabel} asked to upgrade this workspace to ${tierLabel}${featureSuffix}. Open Settings → Billing to upgrade.`,
      sourceType: 'SYSTEM',
      sourceId: request.id,
      actionUrl,
      metadata: {
        requestId: request.id,
        requestedByUserId: requesterId,
        targetTier: request.targetTier,
        feature: request.feature,
      },
    }));

    if (summary.failed + summary.pending + summary.processing > 0) {
      throw new ServiceUnavailableException(
        'Workspace admin notifications are still pending. Please retry the upgrade request.',
      );
    }

    this.logger.log(
      `Upgrade to ${request.targetTier} requested by ${requesterId} in org ${organizationId}; delivered ${summary.delivered}/${recipients.length} admin notifications`,
    );

    return {
      requested: true,
      alreadyRequested: false,
      notifiedAdmins: summary.delivered,
    };
  }

  private billingSettingsUrl(): string {
    const frontendUrl = this.configService.get('FRONTEND_URL') ?? 'https://app.collabute.com';
    return `${frontendUrl.replace(/\/$/, '')}/app/settings#billing`;
  }
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}
