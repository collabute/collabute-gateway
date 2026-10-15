import { Module } from '@nestjs/common';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { EmailModule } from '@/core/email/email.module';
import { AgentAccessModule } from '@/agent/agent-access/agent-access.module';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';

@Module({
  imports: [SessionModule, RoutingModule, BillingModule, EmailModule, AgentAccessModule],
  controllers: [TeamController],
  providers: [TeamService],
  exports: [TeamService],
})
export class TeamModule {}
