import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { noul, TypeSafeClient } from '@typesafe-ai/sdk';
import { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema/meetings';
import type { RequestUser } from '@/identity/session/types';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import { isQuestionText, shouldOfferCoachFromNoul } from './live-coach.logic';

export type LiveCoachSource = 'typesafe' | 'fallback';

export interface LiveCoachJudgeResult {
  offer: boolean;
  noul: number | null;
  source: LiveCoachSource;
}

@Injectable()
export class LiveCoachService {
  private readonly logger = new Logger(LiveCoachService.name);
  private client: Pick<TypeSafeClient, 'systemOne'> | null = null;

  constructor(private readonly drizzle: DrizzleService) {}

  createClient = (apiKey: string): Pick<TypeSafeClient, 'systemOne'> =>
    new TypeSafeClient({
      apiKey,
      timeout: 2500,
      logLevel: 'warn',
    });

  async judge(input: {
    meetingId: string;
    utterance: string;
    user: RequestUser;
    organizationId: string;
  }): Promise<LiveCoachJudgeResult> {
    await this.assertMeetingAccess(input);

    const apiKey = process.env.TYPESAFE_API_KEY?.trim();
    if (!apiKey) {
      return {
        offer: isQuestionText(input.utterance),
        noul: null,
        source: 'fallback',
      };
    }

    try {
      const client = this.getClient(apiKey);
      const { answers } = await client.systemOne({
        state: { utterance: input.utterance },
        questions: {
          needsReply: noul(
            'Does `utterance` ask the user something that needs a spoken reply right now?',
            {
              true: 'A direct question, request, or check that expects the user to answer.',
              false:
                'Small talk, rhetorical speech, statements, or questions aimed at someone else.',
            },
          ),
        },
      });
      const noulValue = answers.needsReply.noul;
      const offer = shouldOfferCoachFromNoul(noulValue);
      this.logger.log({
        meetingId: input.meetingId,
        noul: noulValue,
        offer,
        source: 'typesafe',
      });
      return { offer, noul: noulValue, source: 'typesafe' };
    } catch (error) {
      this.logger.warn('TypeSafe live-coach judgment failed; using heuristic', error);
      return {
        offer: isQuestionText(input.utterance),
        noul: null,
        source: 'fallback',
      };
    }
  }

  private getClient(apiKey: string): Pick<TypeSafeClient, 'systemOne'> {
    this.client ??= this.createClient(apiKey);
    return this.client;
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
      throw new NotFoundException({ code: 'MEETING_NOT_FOUND', message: 'Meeting not found' });
    }

    throw new ForbiddenException({
      code: 'MEETING_ACCESS_DENIED',
      message: 'You do not have access to this meeting.',
    });
  }
}
