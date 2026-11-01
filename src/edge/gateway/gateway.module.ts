import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { ProxyModule } from '@/edge/proxy/proxy.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { VoiceTokenController } from './voice-token.controller';
import { VoiceTokenService } from './voice-token.service';
import { RealtimeVoiceController } from './realtime-voice.controller';
import { RealtimeVoiceService } from './realtime-voice.service';
import { TtsController } from './tts.controller';
import { TtsService } from './tts.service';
import { LiveCoachController } from './live-coach.controller';
import { LiveCoachService } from './live-coach.service';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule],
  controllers: [
    VoiceTokenController,
    RealtimeVoiceController,
    TtsController,
    LiveCoachController,
    GatewayController,
  ],
  providers: [VoiceTokenService, RealtimeVoiceService, TtsService, LiveCoachService],
})
export class GatewayModule {}
