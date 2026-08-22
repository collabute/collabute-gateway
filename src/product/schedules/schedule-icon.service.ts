import { Injectable, Logger } from '@nestjs/common';
import { createGateway } from '@ai-sdk/gateway';
import { generateImage } from 'ai';
import { ConfigService } from '@/core/config/config.service';
import { FileStorageService } from '@/core/storage/file-storage.service';
import { SCHEDULE_ICON_MODEL } from '@/intelligence/ai/model-constants';
import { SchedulesService } from './schedules.service';

export interface GenerateScheduleIconInput {
  scheduleId: string;
  organizationId: string;
  name: string;
  prompt: string;
  kind: string;
}

export function buildScheduleIconPrompt(input: {
  name: string;
  prompt: string;
  kind: string;
}): string {
  const promptSummary = input.prompt.trim().slice(0, 200);
  const tones =
    input.kind === 'RECURRING'
      ? 'teal and cyan'
      : 'sky and blue';

  return [
    `App icon for a work automation. Name: "${input.name}". Purpose: "${promptSummary}".`,
    `Style: minimal flat vector, single centered symbolic object, soft gradient background,`,
    `dark-mode friendly ${tones} tones, rounded-square composition, professional SaaS,`,
    `no text, no letters, no faces, no words.`,
  ].join(' ');
}

@Injectable()
export class ScheduleIconService {
  private readonly logger = new Logger(ScheduleIconService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly fileStorage: FileStorageService,
    private readonly schedulesService: SchedulesService,
  ) {}

  /**
   * Generate an icon via Vercel AI Gateway, upload to S3, and persist iconUrl.
   * Soft-fails: logs and returns null so schedule creation is never blocked.
   */
  async generateAndAttachIcon(
    input: GenerateScheduleIconInput,
  ): Promise<string | null> {
    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) {
      this.logger.warn('AI_GATEWAY_API_KEY not configured — skipping schedule icon');
      return null;
    }

    if (!this.fileStorage.isEnabled()) {
      this.logger.warn('S3 storage not configured — skipping schedule icon');
      return null;
    }

    try {
      const gateway = createGateway({ apiKey });
      const prompt = buildScheduleIconPrompt(input);

      // Gateway returns ImageModelV4; current `ai` generateImage typings accept V2/V3/string.
      const model = gateway.imageModel(SCHEDULE_ICON_MODEL) as unknown as Parameters<
        typeof generateImage
      >[0]['model'];

      const { image } = await generateImage({
        model,
        prompt,
        size: '512x512',
      });

      const buffer = Buffer.from(image.uint8Array);
      const stored = await this.fileStorage.uploadScheduleIcon(
        input.organizationId,
        input.scheduleId,
        buffer,
        'image/png',
      );

      if (!stored.publicUrl) {
        this.logger.warn(
          `Schedule icon uploaded without public URL for ${input.scheduleId} — skipping attach`,
        );
        return null;
      }

      await this.schedulesService.updateScheduleIcon(input.scheduleId, stored.publicUrl);

      this.logger.log(`Attached icon for schedule ${input.scheduleId}`);
      return stored.publicUrl;
    } catch (error) {
      this.logger.warn(
        `Failed to generate schedule icon for ${input.scheduleId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
