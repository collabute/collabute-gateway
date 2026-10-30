import { Module } from '@nestjs/common';
import { BillingModule } from '@/commerce/billing/billing.module';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { ImessageController } from './imessage.controller';
import { ImessagePhotonBridge } from './imessage-photon.bridge';
import { ImessageService } from './imessage.service';
import { InternalImessageController } from './internal-imessage.controller';

/**
 * iMessage agent (Photon): the desktop settings API at /api/imessage and the
 * internal status and direct-message endpoints at /internal/imessage. Moved
 * from the communication service; inbound messages are still handled there.
 */
@Module({
  imports: [ConfigModule, DatabaseModule, BillingModule],
  controllers: [ImessageController, InternalImessageController],
  providers: [ImessagePhotonBridge, ImessageService],
  exports: [ImessagePhotonBridge, ImessageService],
})
export class ImessageModule {}
