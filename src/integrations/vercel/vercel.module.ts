import { Module } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { VercelController } from './vercel.controller';
import { InternalVercelController } from './internal-vercel.controller';
import { VercelOAuthService } from './vercel-oauth.service';

@Module({
  imports: [ConfigModule, DatabaseModule, SessionModule, RoutingModule],
  controllers: [VercelController, InternalVercelController],
  providers: [TokenEncryptionService, VercelOAuthService],
  exports: [VercelOAuthService],
})
export class VercelModule {}
