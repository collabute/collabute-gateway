import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@/core/config/config.module';
import { DatabaseModule } from '@/database/database.module';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ImplementationModule } from '@/implementation/implementation.module';
import { GithubController } from './github.controller';
import { InternalGithubController } from './internal-github.controller';
import { GithubAppService } from './github-app.service';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    SessionModule,
    RoutingModule,
    forwardRef(() => ImplementationModule),
  ],
  controllers: [GithubController, InternalGithubController],
  providers: [TokenEncryptionService, GithubAppService],
  exports: [GithubAppService],
})
export class GithubModule {}
