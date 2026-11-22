import { Global, Module } from '@nestjs/common';
import { PlatformAdminModule } from '@/product/platform-admin/platform-admin.module';
import { AudienceService } from './audience.service';
import { AutomationConditions } from './automation-conditions';
import { AutomationEventsService } from './automation-events';
import { ComposerSender } from './composer-sender';
import { EmailAssetsService } from './email-assets.service';
import { EmailAutomationsService } from './email-automations.service';
import { EmailCampaignsService } from './email-campaigns.service';
import { EmailComposerController } from './email-composer.controller';
import { EmailComposerRunner } from './email-composer.runner';
import { EmailTemplatesService } from './email-templates.service';

/**
 * Admin email composer: templates, drafts, campaigns, image uploads and
 * event-triggered automations, with a background sender. Global so billing,
 * signup and team code can record automation events.
 */
@Global()
@Module({
  imports: [PlatformAdminModule],
  controllers: [EmailComposerController],
  providers: [
    AudienceService,
    AutomationConditions,
    AutomationEventsService,
    ComposerSender,
    EmailAssetsService,
    EmailAutomationsService,
    EmailCampaignsService,
    EmailComposerRunner,
    EmailTemplatesService,
  ],
  exports: [AutomationEventsService],
})
export class EmailComposerModule {}
