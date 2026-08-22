import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { CodingAgentsController } from './coding-agents.controller';
import { CodingAgentsService } from './coding-agents.service';

@Module({
  imports: [ConfigModule, DatabaseModule, SessionModule],
  controllers: [CodingAgentsController],
  providers: [TokenEncryptionService, CodingAgentsService],
  exports: [CodingAgentsService],
})
export class CodingAgentsModule {}
