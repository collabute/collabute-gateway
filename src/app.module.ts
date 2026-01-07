import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis/redis.module';
import { SessionModule } from './session/session.module';
import { RoutingModule } from './routing/routing.module';
import { ProxyModule } from './proxy/proxy.module';
import { CommonModule } from './common/common.module';
import { GatewayModule } from './gateway/gateway.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { GoogleModule } from './integrations/google/google.module';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    RedisModule,
    SessionModule,
    RoutingModule,
    ProxyModule,
    CommonModule,
    HealthModule,
    AuthModule, // Auth routes must be before GatewayModule (catch-all)
    GoogleModule, // Google integration routes
    GatewayModule,
  ],
})
export class AppModule {}
