import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthGuard } from './guards/auth.guard';
import { GatewayExceptionFilter } from './filters/gateway-exception.filter';
import { CorsInterceptor } from './interceptors/cors.interceptor';
import { LoggingInterceptor } from './interceptors/logging.interceptor';
import { SessionModule } from '@/identity/session/session.module';
import { RoutingModule } from '@/edge/routing/routing.module';
import { ThrottlerGuard } from '@nestjs/throttler';

@Global()
@Module({
  imports: [SessionModule, RoutingModule],
  providers: [
    AuthGuard,
    {
      provide: APP_GUARD,
      useExisting: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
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
  exports: [AuthGuard],
})
export class CommonModule {}
