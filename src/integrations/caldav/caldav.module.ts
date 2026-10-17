import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { CalendarMeetingServiceClient } from '@/integrations/shared/calendar-meeting-service.client';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { CaldavController } from './caldav.controller';
import { CaldavDiscoveryService } from './caldav-discovery.service';
import { CaldavService } from './caldav.service';

@Module({
  imports: [ConfigModule, DatabaseModule, IntegrationNotificationModule],
  controllers: [CaldavController],
  providers: [
    TokenEncryptionService,
    CalendarMeetingServiceClient,
    CaldavDiscoveryService,
    CaldavService,
  ],
  exports: [CaldavService],
})
export class CaldavModule {}
