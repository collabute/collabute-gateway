import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { JiraController } from './jira.controller';
import { InternalJiraController } from './internal-jira.controller';
import { JiraOAuthService } from './jira-oauth.service';

/**
 * Jira Module
 *
 * Handles Jira OAuth for Atlassian Cloud:
 * - OAuth 2.0 (3LO) flow
 * - Status and disconnect endpoints
 *
 * Jira API operations (projects, issues, sync) are handled by the task-service.
 */
@Module({
  imports: [ConfigModule, DatabaseModule, SessionModule, RoutingModule, InngestModule],
  controllers: [JiraController, InternalJiraController],
  providers: [TokenEncryptionService, WebhookRegistrationService, JiraOAuthService],
  exports: [JiraOAuthService],
})
export class JiraModule {}
