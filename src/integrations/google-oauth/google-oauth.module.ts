import { Module } from '@nestjs/common';
import { GoogleOAuthController } from './google-oauth.controller';
import { GoogleOAuthService } from './google-oauth.service';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';

@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [GoogleOAuthController],
  providers: [GoogleOAuthService],
  exports: [GoogleOAuthService],
})
export class GoogleOAuthModule {}
