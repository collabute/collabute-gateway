import { Module } from '@nestjs/common';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { PosthogMcpController } from './posthog-mcp.controller';
import { InternalPosthogMcpController } from './internal-posthog-mcp.controller';
import { PosthogMcpOAuthService } from './posthog-mcp-oauth.service';

@Module({
  imports: [PermissionsModule],
  controllers: [PosthogMcpController, InternalPosthogMcpController],
  providers: [TokenEncryptionService, PosthogMcpOAuthService],
  exports: [PosthogMcpOAuthService],
})
export class PosthogMcpModule {}
