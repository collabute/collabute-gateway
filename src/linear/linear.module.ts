import { Module } from '@nestjs/common';
import { ConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';
import { TokenEncryptionService } from '@/common/services/token-encryption.service';
import { WebhookRegistrationService } from '@/common/services/webhook-registration.service';
import { InngestModule } from '@/inngest/inngest.module';
import { LinearController } from './linear.controller';
import { InternalLinearController } from './internal-linear.controller';
import { LinearOAuthService } from './linear-oauth.service';
import { LinearAgentService } from './linear-agent.service';
import { LinearAgentActivityService } from './linear-agent-activity.service';

/**
 * Unified Linear Module
 *
 * Consolidates all Linear OAuth functionality:
 * - User OAuth flow (workspace connection)
 * - Agent OAuth flow (app installation with actor=app)
 * - Agent webhook handling
 * - Status and disconnect endpoints
 *
 * Replaces the previous LinearAgentModule and moves OAuth logic from task-service.
 */
@Module({
  imports: [ConfigModule, DatabaseModule, SessionModule, RoutingModule, InngestModule],
  controllers: [LinearController, InternalLinearController],
  providers: [
    TokenEncryptionService,
    WebhookRegistrationService,
    LinearOAuthService,
    LinearAgentService,
    LinearAgentActivityService,
  ],
  exports: [LinearOAuthService, LinearAgentService, LinearAgentActivityService],
})
export class LinearModule {}
