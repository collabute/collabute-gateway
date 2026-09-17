import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { ProxyModule } from '@/edge/proxy/proxy.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { VoiceTokenController } from './voice-token.controller';
import { VoiceTokenService } from './voice-token.service';
import { LiveCoachController } from './live-coach.controller';
import { LiveCoachService } from './live-coach.service';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule],
  controllers: [VoiceTokenController, LiveCoachController, GatewayController],
  providers: [VoiceTokenService, LiveCoachService],
})
export class GatewayModule {}
