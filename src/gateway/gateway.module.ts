import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/permissions/permissions.module';
import { ProxyModule } from '@/proxy/proxy.module';

@Module({
  imports: [ProxyModule, PermissionsModule],
  controllers: [GatewayController],
})
export class GatewayModule {}
