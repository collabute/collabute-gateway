import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { CalendarMeetingServiceClient } from '@/integrations/shared/calendar-meeting-service.client';
import { BookingConnectionsService } from './booking-connections.service';
import { BookingWebhooksController } from './booking-webhooks.controller';
import { BookingWebhooksService } from './booking-webhooks.service';

@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [BookingWebhooksController],
  providers: [
    TokenEncryptionService,
    CalendarMeetingServiceClient,
    BookingConnectionsService,
    BookingWebhooksService,
  ],
  exports: [BookingConnectionsService, CalendarMeetingServiceClient, TokenEncryptionService],
})
export class BookingProvidersModule {}
