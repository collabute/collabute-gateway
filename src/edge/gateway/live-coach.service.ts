import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema/meetings';
import type { RequestUser } from '@/identity/session/types';
import { AI_GATEWAY_EVALUATE_URL } from '@/intelligence/ai/dictation-route';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import { isQuestionText, shouldOfferCoachFromNoul } from './live-coach.logic';

/** TypeSafe's Jev model, reached through the Vercel AI Gateway (no direct TypeSafe account). */
export const LIVE_COACH_MODEL = 'typesafe-ai/jev' as const;
const LIVE_COACH_TIMEOUT_MS = 2_500;

export type LiveCoachSource = 'typesafe' | 'fallback';

export interface LiveCoachJudgeResult {
  offer: boolean;
  noul: number | null;
  source: LiveCoachSource;
}

@Injectable()
export class LiveCoachService {
  private readonly logger = new Logger(LiveCoachService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  async judge(input: {
    meetingId: string;
    utterance: string;
    user: RequestUser;
    organizationId: string;
  }): Promise<LiveCoachJudgeResult> {
    await this.assertMeetingAccess(input);

    const apiKey = this.configService.get('AI_GATEWAY_API_KEY');
    if (!apiKey) {
      return {
        offer: isQuestionText(input.utterance),
        noul: null,
        source: 'fallback',
      };
    }

    try {
      const probability = await this.evaluate(apiKey, input.utterance);
      const offer = shouldOfferCoachFromNoul(probability);
      this.logger.log({
        meetingId: input.meetingId,
        noul: probability,
        offer,
        source: 'typesafe',
      });
      return { offer, noul: probability, source: 'typesafe' };
    } catch (error) {
      this.logger.warn('Live-coach judgment failed; using heuristic', error);
      return {
        offer: isQuestionText(input.utterance),
        noul: null,
        source: 'fallback',
      };
    }
  }

  private async evaluate(apiKey: string, utterance: string): Promise<number> {
    const response = await fetch(AI_GATEWAY_EVALUATE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(liveCoachEvaluationBody(utterance)),
      signal: AbortSignal.timeout(LIVE_COACH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Live-coach judgment failed: ${response.status}`);
    }
    const probability = readNeedsReplyProbability(await response.json());
    if (probability === null) throw new Error('Live-coach judgment had no probability');
    return probability;
  }

  private async assertMeetingAccess(input: {
    meetingId: string;
    user: RequestUser;
    organizationId: string;
  }): Promise<void> {
    const accessible = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(
        and(
          eq(meetings.id, input.meetingId),
          eq(meetings.organizationId, input.organizationId),
          buildMeetingAccessCondition({
            userId: input.user.id,
            organizationId: input.organizationId,
          }),
        ),
      )
      .limit(1);

    if (accessible.length > 0) return;

    const [existing] = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(
        and(eq(meetings.id, input.meetingId), eq(meetings.organizationId, input.organizationId)),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException({
        code: 'MEETING_NOT_FOUND',
        message: 'Meeting not found',
      });
    }

    throw new ForbiddenException({
      code: 'MEETING_ACCESS_DENIED',
      message: 'You do not have access to this meeting.',
    });
  }
}

export function liveCoachEvaluationBody(utterance: string) {
  return {
    model: LIVE_COACH_MODEL,
    state: { utterance },
    questions: {
      needsReply: {
        type: 'boolean' as const,
        instructions:
          'Does `utterance` ask the user something that needs a spoken reply right now?',
        criteria: {
          true: 'A direct question, request, or check that expects the user to answer.',
          false: 'Small talk, rhetorical speech, statements, or questions aimed at someone else.',
        },
      },
    },
  };
}

export function readNeedsReplyProbability(body: unknown): number | null {
  const answer = (body as { answers?: { needsReply?: { probability?: unknown } } } | null)?.answers
    ?.needsReply;
  const probability = answer?.probability;
  return typeof probability === 'number' && Number.isFinite(probability) ? probability : null;
}
