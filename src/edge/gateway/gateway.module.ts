import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { ProxyModule } from '@/edge/proxy/proxy.module';
import { BillingModule } from '@/commerce/billing/billing.module';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule],
  controllers: [GatewayController],
})
export class GatewayModule {}
