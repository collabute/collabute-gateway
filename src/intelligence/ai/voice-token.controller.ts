import { Controller, Header, Post } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { VoiceTokenService } from './voice-token.service';

@Controller('api/ai/voice-token')
export class VoiceTokenController {
  constructor(private readonly voiceTokenService: VoiceTokenService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  async mint(@CurrentUser() _user: RequestUser) {
    return this.voiceTokenService.mintTranscriptionToken();
  }
}
