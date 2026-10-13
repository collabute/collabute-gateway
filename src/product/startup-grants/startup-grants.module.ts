import { Module } from '@nestjs/common';
import { BillingModule } from '@/commerce/billing/billing.module';
import { StartupGrantsController } from './startup-grants.controller';
import { StartupGrantsService } from './startup-grants.service';

@Module({
  imports: [BillingModule],
  controllers: [StartupGrantsController],
  providers: [StartupGrantsService],
  exports: [StartupGrantsService],
})
export class StartupGrantsModule {}
