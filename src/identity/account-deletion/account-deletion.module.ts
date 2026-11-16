import { Module } from '@nestjs/common';
import { BillingModule } from '@/commerce/billing/billing.module';
import { TeamModule } from '@/identity/team/team.module';
import { SessionModule } from '@/identity/session/session.module';
import { AccountDeletionController } from './account-deletion.controller';
import { AccountDeletionService } from './account-deletion.service';

@Module({
  imports: [BillingModule, TeamModule, SessionModule],
  controllers: [AccountDeletionController],
  providers: [AccountDeletionService],
})
export class AccountDeletionModule {}
