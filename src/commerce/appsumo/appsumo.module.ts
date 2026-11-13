import { Module } from '@nestjs/common';
import { BillingModule } from '@/commerce/billing/billing.module';
import { PlatformAdminGuard } from '@/product/platform-admin/platform-admin.guard';
import { AppSumoAdminController } from './appsumo-admin.controller';
import { AppSumoLicensingService } from './appsumo-licensing.service';
import { AppSumoOAuthController } from './appsumo-oauth.controller';
import { AppSumoStore } from './appsumo.store';
import { AppSumoWebhookController } from './appsumo-webhook.controller';

@Module({
  imports: [BillingModule],
  controllers: [AppSumoWebhookController, AppSumoOAuthController, AppSumoAdminController],
  providers: [AppSumoStore, AppSumoLicensingService, PlatformAdminGuard],
})
export class AppSumoModule {}
