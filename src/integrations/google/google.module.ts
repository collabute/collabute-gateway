import { Module } from '@nestjs/common';
import { ConfigModule } from '@/config/config.module';
import { IntegrationCommonModule } from '../common/integration-common.module';
import { GoogleOAuthController } from './google-oauth.controller';
import { InternalGoogleController } from './internal-google.controller';
import { GoogleCalendarService } from './google-calendar.service';
import { GoogleTokenService } from './google-token.service';

@Module({
  imports: [ConfigModule, IntegrationCommonModule],
  controllers: [GoogleOAuthController, InternalGoogleController],
  providers: [GoogleCalendarService, GoogleTokenService],
  exports: [GoogleCalendarService],
})
export class GoogleModule {}
