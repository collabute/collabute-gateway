import { Module, forwardRef } from '@nestjs/common';
import { BillingModule } from '@/commerce/billing/billing.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { InngestService } from '@/jobs/inngest/inngest.service';
import { GranolaApiClient } from './granola-api.client';
import { GranolaController } from './granola.controller';
import { GranolaService } from './granola.service';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    SessionModule,
    // BillingModule → EmailModule → InngestModule → GranolaModule.
    // An eager BillingModule import is undefined on that path and crashes
    // gateway + cron on boot (same failure mode as SchedulesModule).
    forwardRef(() => BillingModule),
  ],
  controllers: [GranolaController],
  providers: [TokenEncryptionService, InngestService, GranolaApiClient, GranolaService],
  exports: [GranolaService],
})
export class GranolaModule {}
