import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BillingService } from './billing.service';

@Injectable()
export class BillingMaintenanceService {
  private readonly logger = new Logger(BillingMaintenanceService.name);

  constructor(private readonly billingService: BillingService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async clearLegacyPendingBillingChanges(): Promise<void> {
    try {
      await this.billingService.clearLegacyPendingBillingChanges();
    } catch (error) {
      this.logger.warn(`Failed to clear legacy pending billing changes: ${String(error)}`);
    }
  }

  // Safety net: stale paid-but-free rows are normally reconciled in the
  // background when a request touches them; this catches rows no request hits.
  @Cron(CronExpression.EVERY_HOUR)
  async reconcileStaleBillingRows(): Promise<void> {
    try {
      await this.billingService.reconcileAllStaleRows();
      await this.billingService.syncAllSeatQuantities();
    } catch (error) {
      this.logger.warn(`Failed to reconcile billing rows: ${String(error)}`);
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async applyPendingReferralCredits(): Promise<void> {
    try {
      await this.billingService.applyAllPendingReferralCredits();
    } catch (error) {
      this.logger.warn(`Failed to apply referral credits: ${String(error)}`);
    }
  }
}
