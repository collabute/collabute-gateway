import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { createGateway } from '@ai-sdk/gateway';
import { transcribe } from 'ai';
import { ConfigService } from '@/core/config/config.service';
import { FLOW_TRANSCRIPTION_MODEL } from './flow-transcribe';

@Injectable()
export class FlowTranscribeService {
  private readonly logger = new Logger(FlowTranscribeService.name);

  constructor(private readonly configService: ConfigService) {}

  /** The finished take, as text. Throws when the model can't be reached. */
  async transcribe(audio: Uint8Array, language?: string): Promise<string> {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException({ code: 'VOICE_TRANSCRIPTION_UNAVAILABLE' });
    }
    try {
      const result = await transcribe({
        model: createGateway({ apiKey }).transcriptionModel(FLOW_TRANSCRIPTION_MODEL),
        audio,
        ...(language ? { providerOptions: { azure: { language } } } : {}),
      });
      return result.text.trim();
    } catch (error) {
      this.logger.error(
        `Flow transcription failed code=VOICE_TRANSCRIPTION_UNAVAILABLE ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
      throw new ServiceUnavailableException({ code: 'VOICE_TRANSCRIPTION_UNAVAILABLE' });
    }
  }
}
