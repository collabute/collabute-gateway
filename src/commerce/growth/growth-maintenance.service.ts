import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AffiliatesService } from '@/commerce/affiliates/affiliates.service';
import { ReferralService } from '@/commerce/referral/referral.service';

/** Retries referral free months and affiliate bounties whose first attempt failed. */
@Injectable()
export class GrowthMaintenanceService {
  private readonly logger = new Logger(GrowthMaintenanceService.name);

  constructor(
    private readonly referralService: ReferralService,
    private readonly affiliatesService: AffiliatesService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async retryRewards(): Promise<void> {
    try {
      await this.referralService.retryUnrewardedReferrals();
      await this.affiliatesService.retryMissingBounties();
    } catch (error) {
      this.logger.warn(`Growth reward retry failed: ${String(error)}`);
    }
  }
}
