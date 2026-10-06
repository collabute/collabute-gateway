import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { OAuthTokenBackfillService } from './oauth-token-backfill.service';

@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [TokenEncryptionService, OAuthTokenBackfillService],
})
export class OAuthTokenBackfillModule {}
