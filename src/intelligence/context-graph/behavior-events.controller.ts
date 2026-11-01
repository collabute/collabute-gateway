import { BadRequestException, Body, Controller, Get, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import {
  BEHAVIOR_EVENT_CATEGORIES,
  BEHAVIOR_EVENT_SOURCES,
  BEHAVIOR_LEARNING_SERVICE,
  type BehaviorEventInput,
  type BehaviorLearningWriter,
} from './interfaces/behavior-learning.interface';

const behaviorEventSchema = z.object({
  eventType: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-zA-Z0-9_.:-]+$/),
  category: z.enum(BEHAVIOR_EVENT_CATEGORIES),
  source: z.enum(BEHAVIOR_EVENT_SOURCES).optional(),
  surface: z.string().trim().min(1).max(80).optional(),
  targetType: z.string().trim().min(1).max(80).optional(),
  targetId: z.string().trim().min(1).max(160).optional(),
  sessionId: z.string().trim().min(1).max(160).optional(),
  occurredAt: z.string().datetime().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const recordBehaviorEventsSchema = z.object({
  events: z.array(behaviorEventSchema).min(1).max(50),
});

@Controller('api/behavior')
export class BehaviorEventsController {
  constructor(
    @Inject(BEHAVIOR_LEARNING_SERVICE)
    private readonly behaviorLearning: BehaviorLearningWriter,
  ) {}

  @Post('events')
  async recordEvents(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const organizationId = this.requireOrganization(user);
    const parsed = recordBehaviorEventsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    return this.behaviorLearning.recordEvents(
      user.id,
      organizationId,
      parsed.data.events.map((event) => ({
        ...event,
        source: 'desktop' as const,
      })) as BehaviorEventInput[],
    );
  }

  @Get('profile')
  async getProfile(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrganization(user);
    return this.behaviorLearning.getAdaptationProfile(user.id, organizationId);
  }

  private requireOrganization(user: RequestUser): string {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('Active organization is required');
    }

    return user.activeOrganizationId;
  }
}
