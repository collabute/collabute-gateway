import { Module } from '@nestjs/common';
import { WebsiteSignupsController } from './website-signups.controller';
import { WebsiteSignupsService } from './website-signups.service';

@Module({
  controllers: [WebsiteSignupsController],
  providers: [WebsiteSignupsService],
  exports: [WebsiteSignupsService],
})
export class WebsiteSignupsModule {}
