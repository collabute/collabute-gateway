import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { ProxyModule } from '@/edge/proxy/proxy.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { VoiceTokenController } from './voice-token.controller';
import { VoiceTokenService } from './voice-token.service';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule],
  controllers: [VoiceTokenController, GatewayController],
  providers: [VoiceTokenService],
})
export class GatewayModule {}
