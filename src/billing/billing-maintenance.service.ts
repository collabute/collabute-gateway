import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BillingService } from './billing.service';

@Injectable()
export class BillingMaintenanceService {
  private readonly logger = new Logger(BillingMaintenanceService.name);

  constructor(private readonly billingService: BillingService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async applyDueBillingChanges(): Promise<void> {
    try {
      await this.billingService.applyDueBillingMaintenance();
    } catch (error) {
      this.logger.warn(`Failed to apply due billing changes: ${String(error)}`);
    }
  }
}
