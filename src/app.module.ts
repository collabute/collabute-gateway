import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis/redis.module';
import { ContextGraphModule } from './context-graph/context-graph.module';
import { SessionModule } from './session/session.module';
import { RoutingModule } from './routing/routing.module';
import { ProxyModule } from './proxy/proxy.module';
import { CommonModule } from './common/common.module';
import { GatewayModule } from './gateway/gateway.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { WidgetsModule } from './widgets/widgets.module';
import { FoldersModule } from './folders/folders.module';
import { GoogleOAuthModule } from './google-oauth/google-oauth.module';
import { InboxModule } from './inbox/inbox.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    RedisModule,
    ContextGraphModule, // Neo4j context graph for AI agents
    SessionModule,
    RoutingModule,
    ProxyModule,
    CommonModule,
    HealthModule,
    AuthModule, // Auth routes must be before GatewayModule (catch-all)
    WidgetsModule, // Widget token generation for Pipes
    GoogleOAuthModule, // Direct Google OAuth for calendar
    FoldersModule, // User folders/collections for organizing data
    InboxModule, // User inbox notifications
    GatewayModule,
  ],
})
export class AppModule {}
