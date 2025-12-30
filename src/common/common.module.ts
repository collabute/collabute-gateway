import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthGuard } from './guards/auth.guard';
import { GatewayExceptionFilter } from './filters/gateway-exception.filter';
import { CorsInterceptor } from './interceptors/cors.interceptor';
import { LoggingInterceptor } from './interceptors/logging.interceptor';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';

@Global()
@Module({
  imports: [SessionModule, RoutingModule],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_FILTER,
      useClass: GatewayExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: CorsInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: LoggingInterceptor,
    },
  ],
})
export class CommonModule {}
