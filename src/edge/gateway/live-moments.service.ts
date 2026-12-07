import { Injectable, Logger } from '@nestjs/common';
import { generateText, Output } from 'ai';
import type { FlexibleSchema } from 'ai';
import { DrizzleService } from '@/database/drizzle.service';
import type { RequestUser } from '@/identity/session/types';
import { LIVE_MOMENTS_MODEL } from '@/intelligence/ai/model-constants';
import { VercelAiService } from '@/intelligence/ai/vercel-ai.service';
import {
  LIVE_MOMENTS_SYSTEM_PROMPT,
  LIVE_RECAP_SYSTEM_PROMPT,
  buildMomentsUserPrompt,
  buildRecapUserPrompt,
  clampNewFrom,
  cleanRecap,
  filterMoments,
  liveMomentsModelSchema,
  liveRecapModelSchema,
  type LiveMomentsMode,
  type LiveMomentsResult,
  type LiveTranscriptLine,
} from './live-moments.logic';
import { assertMeetingAccess } from './meeting-access';

export const LIVE_MOMENTS_TIMEOUT_MS = 10_000;

export interface LiveMomentsInput {
  meetingId: string;
  mode: LiveMomentsMode;
  lines: LiveTranscriptLine[];
  newFrom: number;
  alreadyShown: string[];
  user: RequestUser;
  organizationId: string;
}

const empty = (): LiveMomentsResult => ({ moments: [], recap: [] });

@Injectable()
export class LiveMomentsService {
  private readonly logger = new Logger(LiveMomentsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly aiService: VercelAiService,
  ) {}

  async detect(input: LiveMomentsInput): Promise<LiveMomentsResult> {
    await assertMeetingAccess(this.drizzle.db, {
      meetingId: input.meetingId,
      userId: input.user.id,
      organizationId: input.organizationId,
    });

    if (!this.aiService.isAvailable()) return empty();

    const started = Date.now();
    // Meeting id, mode, counts and timings only: transcript text and titles never reach logs.
    const logContext = `meetingId=${input.meetingId} mode=${input.mode} lines=${input.lines.length}`;
    try {
      const result =
        input.mode === 'recap' ? await this.recap(input) : await this.moments(input);
      this.logger.log(
        `Live moments ${logContext} moments=${result.moments.length} ` +
          `recap=${result.recap.length} ms=${Date.now() - started}`,
      );
      return result;
    } catch (error) {
      const status = (error as { statusCode?: unknown })?.statusCode;
      this.logger.warn(
        `Live moments failed ${logContext} error=${errorName(error)}` +
          (typeof status === 'number' ? ` status=${status}` : '') +
          ` ms=${Date.now() - started}`,
      );
      return empty();
    }
  }

  private async moments(input: LiveMomentsInput): Promise<LiveMomentsResult> {
    const newFrom = clampNewFrom(input.newFrom, input.lines.length);
    const output = await this.generate(input, {
      instructions: LIVE_MOMENTS_SYSTEM_PROMPT,
      prompt: buildMomentsUserPrompt({
        lines: input.lines,
        newFrom,
        alreadyShown: input.alreadyShown,
      }),
      schema: liveMomentsModelSchema,
    });
    const moments = filterMoments({
      candidates: (output as { moments?: unknown } | null)?.moments,
      newLines: input.lines.slice(newFrom).map((line) => line.text),
      alreadyShown: input.alreadyShown,
    });
    return { moments, recap: [] };
  }

  private async recap(input: LiveMomentsInput): Promise<LiveMomentsResult> {
    const output = await this.generate(input, {
      instructions: LIVE_RECAP_SYSTEM_PROMPT,
      prompt: buildRecapUserPrompt(input.lines),
      schema: liveRecapModelSchema,
    });
    return { moments: [], recap: cleanRecap((output as { recap?: unknown } | null)?.recap) };
  }

  private async generate(
    input: LiveMomentsInput,
    request: { instructions: string; prompt: string; schema: unknown },
  ): Promise<unknown> {
    const { output } = await generateText({
      model: await this.aiService.getLanguageModel(LIVE_MOMENTS_MODEL, {
        distinctId: input.user.id,
        traceId: `live_moments_${input.organizationId}_${Date.now()}`,
        groups: { organization: input.organizationId },
        privacyMode: true,
        properties: { aiSurface: 'gateway-live-moments', mode: input.mode },
      }),
      instructions: request.instructions,
      prompt: request.prompt,
      // Shallow `unknown` instantiation avoids the `DeepPartial` recursion limit;
      // the result is checked field by field in the logic module.
      output: Output.object<unknown>({
        schema: request.schema as FlexibleSchema<unknown>,
      }),
      temperature: 0.2,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(LIVE_MOMENTS_TIMEOUT_MS),
    });
    return output;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
