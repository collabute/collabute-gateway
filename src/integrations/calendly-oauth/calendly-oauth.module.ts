import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { BookingProvidersModule } from '@/integrations/booking-providers/booking-providers.module';
import { IntegrationNotificationModule } from '@/integrations/shared/integration-notification.module';
import { CalendlyOAuthController } from './calendly-oauth.controller';
import { CalendlyOAuthService } from './calendly-oauth.service';

@Module({
  imports: [ConfigModule, BookingProvidersModule, IntegrationNotificationModule],
  controllers: [CalendlyOAuthController],
  providers: [CalendlyOAuthService],
  exports: [CalendlyOAuthService],
})
export class CalendlyOAuthModule {}
