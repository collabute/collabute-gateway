import { Module } from '@nestjs/common';
import { AffiliatesAdminController } from './affiliates-admin.controller';
import { AffiliatesController } from './affiliates.controller';
import { AffiliatesService } from './affiliates.service';

@Module({
  controllers: [AffiliatesController, AffiliatesAdminController],
  providers: [AffiliatesService],
  exports: [AffiliatesService],
})
export class AffiliatesModule {}
