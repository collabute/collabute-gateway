import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createGateway } from '@ai-sdk/gateway';
import { ConfigService } from '@/core/config/config.service';

export const VOICE_TRANSCRIPTION_MODEL = 'microsoft/mai-transcribe-2-streaming' as const;
const VOICE_TOKEN_TTL_SECONDS = 300;

export interface VoiceTranscriptionTokenResponse {
  token: string;
  url: string;
  model: typeof VOICE_TRANSCRIPTION_MODEL;
  expiresAt?: number;
}

@Injectable()
export class VoiceTokenService {
  private readonly logger = new Logger(VoiceTokenService.name);

  constructor(private readonly configService: ConfigService) {}

  async mintTranscriptionToken(): Promise<VoiceTranscriptionTokenResponse> {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException({
        code: 'VOICE_TRANSCRIPTION_UNAVAILABLE',
        message: 'Voice transcription is temporarily unavailable.',
      });
    }

    try {
      const gateway = createGateway({ apiKey });
      const token = await gateway.experimental_transcription.getToken({
        model: VOICE_TRANSCRIPTION_MODEL,
        expiresAfterSeconds: VOICE_TOKEN_TTL_SECONDS,
      });

      return {
        ...token,
        model: VOICE_TRANSCRIPTION_MODEL,
      };
    } catch (error) {
      this.logger.error(
        `Failed to mint voice transcription token: ${
          error instanceof Error ? error.message : 'Unknown Gateway error'
        }`,
      );
      throw new ServiceUnavailableException({
        code: 'VOICE_TRANSCRIPTION_UNAVAILABLE',
        message: 'Voice transcription is temporarily unavailable.',
      });
    }
  }
}
