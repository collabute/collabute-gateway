import { Module } from '@nestjs/common';
import { GatewayController } from './gateway.controller';
import { PermissionsModule } from '@/identity/permissions/permissions.module';
import { ProxyModule } from '@/edge/proxy/proxy.module';
import { BillingModule } from '@/commerce/billing/billing.module';
import { FlowTranscribeController } from './flow-transcribe.controller';
import { FlowTranscribeService } from './flow-transcribe.service';
import { VoiceTokenController } from './voice-token.controller';
import { VoiceTokenService } from './voice-token.service';
import { RealtimeVoiceController } from './realtime-voice.controller';
import { RealtimeVoiceService } from './realtime-voice.service';
import { LiveCoachController } from './live-coach.controller';
import { LiveCoachService } from './live-coach.service';
import { LiveMomentsController } from './live-moments.controller';
import { LiveMomentsService } from './live-moments.service';
import { AiModule } from '@/intelligence/ai/ai.module';

@Module({
  imports: [ProxyModule, PermissionsModule, BillingModule, AiModule],
  controllers: [
    VoiceTokenController,
    FlowTranscribeController,
    RealtimeVoiceController,
    LiveCoachController,
    LiveMomentsController,
    GatewayController,
  ],
  providers: [
    VoiceTokenService,
    FlowTranscribeService,
    RealtimeVoiceService,
    LiveCoachService,
    LiveMomentsService,
  ],
})
export class GatewayModule {}
