import { BadRequestException } from '@nestjs/common';
import { BehaviorEventsController } from './behavior-events.controller';
import type { BehaviorLearningWriter } from './interfaces/behavior-learning.interface';
import type { RequestUser } from '@/identity/session/types';

describe('BehaviorEventsController', () => {
  const user = {
    id: 'user-1',
    activeOrganizationId: 'org-1',
  } as RequestUser;

  function createController() {
    const behaviorLearning = {
      recordEvents: jest.fn().mockResolvedValue({ recorded: 1 }),
      getAdaptationProfile: jest.fn(),
    } as unknown as jest.Mocked<BehaviorLearningWriter>;

    return {
      behaviorLearning,
      controller: new BehaviorEventsController(behaviorLearning),
    };
  }

  it('normalizes public behavior events to desktop source', async () => {
    const { behaviorLearning, controller } = createController();

    await expect(
      controller.recordEvents(user, {
        events: [
          {
            eventType: 'ai.suggestion.accepted',
            category: 'ai_suggestion_outcome',
            source: 'service',
            metadata: { outcome: 'accepted' },
          },
        ],
      }),
    ).resolves.toEqual({ recorded: 1 });

    expect(behaviorLearning.recordEvents).toHaveBeenCalledWith('user-1', 'org-1', [
      expect.objectContaining({
        eventType: 'ai.suggestion.accepted',
        category: 'ai_suggestion_outcome',
        source: 'desktop',
      }),
    ]);
  });

  it('rejects profile/event access without an active organization', async () => {
    const { controller } = createController();

    await expect(
      controller.recordEvents({ id: 'user-1' } as RequestUser, {
        events: [{ eventType: 'chat.opened', category: 'feature_usage' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
