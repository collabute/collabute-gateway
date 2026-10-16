import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { BookingProvidersModule } from '@/integrations/booking-providers/booking-providers.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { CalcomOAuthController } from './calcom-oauth.controller';
import { CalcomOAuthService } from './calcom-oauth.service';

@Module({
  imports: [ConfigModule, BookingProvidersModule, IntegrationNotificationModule],
  controllers: [CalcomOAuthController],
  providers: [CalcomOAuthService],
  exports: [CalcomOAuthService],
})
export class CalcomOAuthModule {}
