import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/permissions/permissions.module';
import { ProxyModule } from '@/proxy/proxy.module';
import { BillingModule } from '@/billing/billing.module';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule],
  controllers: [GatewayController],
})
export class GatewayModule {}
