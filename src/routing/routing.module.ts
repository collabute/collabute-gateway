import { Module } from '@nestjs/common';
import { StaticRouteRegistryService } from './services/static-route-registry.service';
import { ROUTE_REGISTRY } from './interfaces/route-registry.interface';

@Module({
  providers: [
    {
      provide: ROUTE_REGISTRY,
      useClass: StaticRouteRegistryService,
    },
  ],
  exports: [ROUTE_REGISTRY],
})
export class RoutingModule {}
