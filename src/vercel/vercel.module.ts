import { Module } from '@nestjs/common';
import { ConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';
import { TokenEncryptionService } from '@/common/services/token-encryption.service';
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
