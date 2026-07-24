import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import { InngestModule } from '@/jobs/inngest/inngest.module';
import { BillingModule } from '@/commerce/billing/billing.module';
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
  imports: [
    ConfigModule,
    DatabaseModule,
    SessionModule,
    RoutingModule,
    InngestModule,
    BillingModule,
  ],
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
