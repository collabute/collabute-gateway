import { Module } from '@nestjs/common';
import { ConfigModule } from '@/config/config.module';
import { ResendAudienceService } from './resend-audience.service';

@Module({
  imports: [ConfigModule],
  providers: [ResendAudienceService],
  exports: [ResendAudienceService],
})
export class ResendModule {}
