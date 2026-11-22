import { Module } from '@nestjs/common';
import { EmailAnalyticsQueries } from '@/core/email/analytics/email-analytics.queries';
import { StartupGrantsModule } from '@/product/startup-grants/startup-grants.module';
import { PlatformAdminController } from './platform-admin.controller';
import { PlatformAdminEmailsController } from './platform-admin-emails.controller';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformAdminService } from './platform-admin.service';

@Module({
  imports: [StartupGrantsModule],
  controllers: [PlatformAdminController, PlatformAdminEmailsController],
  providers: [PlatformAdminService, PlatformAdminGuard, EmailAnalyticsQueries],
  exports: [PlatformAdminService, PlatformAdminGuard, EmailAnalyticsQueries],
})
export class PlatformAdminModule {}
