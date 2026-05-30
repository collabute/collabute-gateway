import { describe, expect, it, jest, beforeEach } from 'bun:test';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BlockerEscalationService } from './blocker-escalation.service';

function createSelectLimitMock<T>(rows: T[]) {
  const limit = jest.fn().mockResolvedValue(rows);
  const where = jest.fn().mockReturnValue({ limit });
  const from = jest.fn().mockReturnValue({ where });
  const select = jest.fn().mockReturnValue({ from });
  return { select, from, where, limit };
}

describe('BlockerEscalationService', () => {
  const morningBriefing = {
    getActiveBlockersForOrganization: jest.fn(),
    resolveBlockerSourceMeeting: jest.fn(),
  };
  const redis = {
    setJSON: jest.fn(),
    getJSON: jest.fn(),
  };
  const config = {
    get: jest.fn(),
  };

  const baseInput = {
    userId: 'user_1',
    userEmail: 'user@example.com',
    userName: 'User One',
    organizationId: 'org_1',
    organizationName: 'Collabute',
    jobTitle: 'Product Manager',
    membershipRole: 'member',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    config.get.mockImplementation((key: string) => {
      if (key === 'INTERNAL_SERVICE_KEY') return 'test-key';
      if (key === 'MEETING_SERVICE_URL') return 'http://meeting.test';
      if (key === 'COMMUNICATION_SERVICE_URL') return 'http://comm.test';
      return undefined;
    });
    morningBriefing.getActiveBlockersForOrganization.mockResolvedValue([
      {
        id: 'blocker_1',
        title: 'API dependency blocked',
        description: 'Waiting on vendor API keys',
        projectId: 'proj_1',
      },
    ]);
    morningBriefing.resolveBlockerSourceMeeting.mockResolvedValue({
      id: 'meeting_1',
      title: 'Sprint planning',
      dateLabel: 'Today',
    });
    redis.setJSON.mockResolvedValue(undefined);
  });

  it('rejects invalid prepare payloads', async () => {
    const taskSelect = createSelectLimitMock([{ id: 'conn_1' }]);
    const slackSelect = createSelectLimitMock([{ id: 'slack_1' }]);
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(taskSelect.select())
          .mockReturnValueOnce(slackSelect.select()),
      },
    };
    const service = new BlockerEscalationService(
      drizzle as never,
      morningBriefing as never,
      redis as never,
      config as never,
    );

    await expect(
      service.prepare({
        ...baseInput,
        body: { blockerId: '', projectId: 'proj_1', provider: 'linear' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws when blocker is not found for the organization', async () => {
    morningBriefing.getActiveBlockersForOrganization.mockResolvedValue([]);
    const taskSelect = createSelectLimitMock([]);
    const slackSelect = createSelectLimitMock([]);
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(taskSelect.select())
          .mockReturnValueOnce(slackSelect.select()),
      },
    };
    const service = new BlockerEscalationService(
      drizzle as never,
      morningBriefing as never,
      redis as never,
      config as never,
    );

    await expect(
      service.prepare({
        ...baseInput,
        body: {
          blockerId: 'missing',
          projectId: 'proj_1',
          provider: 'linear',
        },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('stores a redis session with a 30 minute ttl when prepare succeeds', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        meetingContext: {
          id: 'meeting_1',
          title: 'Sprint planning',
          dateLabel: 'Today',
          snippets: ['Vendor API keys are still blocked'],
        },
        taskPreview: {
          type: 'task_preview',
          action: 'create',
          pendingId: 'pending_1',
          task: {
            title: 'Unblock vendor API integration',
            priority: 'HIGH',
          },
          requiresConfirmation: true,
        },
      }),
    }) as unknown as typeof fetch;

    const taskSelect = createSelectLimitMock([{ id: 'conn_1' }]);
    const slackSelect = createSelectLimitMock([{ id: 'slack_1' }]);
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(taskSelect.select())
          .mockReturnValueOnce(slackSelect.select()),
      },
    };
    const service = new BlockerEscalationService(
      drizzle as never,
      morningBriefing as never,
      redis as never,
      config as never,
    );

    try {
      const result = await service.prepare({
        ...baseInput,
        body: {
          blockerId: 'blocker_1',
          projectId: 'proj_1',
          provider: 'linear',
        },
      });

      expect(result.sessionId).toBeTruthy();
      expect(result.taskPreview.pendingId).toBe('pending_1');
      expect(result.meetingContext?.title).toBe('Sprint planning');
      expect(redis.setJSON).toHaveBeenCalledWith(
        expect.stringMatching(/^blocker-escalation:/),
        expect.objectContaining({
          blockerId: 'blocker_1',
          projectId: 'proj_1',
          pendingId: 'pending_1',
        }),
        30 * 60,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns missing task provider without calling meeting-service', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn() as unknown as typeof fetch;

    const taskSelect = createSelectLimitMock([]);
    const slackSelect = createSelectLimitMock([{ id: 'slack_1' }]);
    const drizzle = {
      db: {
        select: jest
          .fn()
          .mockReturnValueOnce(taskSelect.select())
          .mockReturnValueOnce(slackSelect.select()),
      },
    };
    const service = new BlockerEscalationService(
      drizzle as never,
      morningBriefing as never,
      redis as never,
      config as never,
    );

    try {
      const result = await service.prepare({
        ...baseInput,
        body: {
          blockerId: 'blocker_1',
          projectId: 'proj_1',
          provider: 'jira',
        },
      });

      expect(result.integrations.taskProvider).toBe('missing');
      expect(result.taskPreview.error).toBe('Task provider not connected');
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('creates a slack draft from a stored session', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        slackSuggestionId: 'suggestion_1',
        recipientName: 'engineering',
        recipientType: 'channel',
        message: 'Blocker escalated with PROJ-123',
        whySuggested: 'Ticket was created from a guided blocker escalation.',
      }),
    }) as unknown as typeof fetch;

    redis.getJSON.mockResolvedValue({
      sessionId: 'session_1',
      organizationId: 'org_1',
      userId: 'user_1',
      blockerId: 'blocker_1',
      projectId: 'proj_1',
      provider: 'linear',
      blockerTitle: 'API dependency blocked',
      meetingTitle: 'Sprint planning',
    });

    const slackSelect = createSelectLimitMock([{ id: 'slack_1' }]);
    const drizzle = { db: { select: jest.fn().mockReturnValue(slackSelect.select()) } };
    const service = new BlockerEscalationService(
      drizzle as never,
      morningBriefing as never,
      redis as never,
      config as never,
    );

    try {
      const result = await service.createSlackDraft({
        userId: 'user_1',
        organizationId: 'org_1',
        sessionId: 'session_1',
        body: {
          ticketKey: 'PROJ-123',
          ticketUrl: 'https://linear.app/acme/issue/PROJ-123',
          ticketTitle: 'Unblock vendor API integration',
          blockerTitle: 'API dependency blocked',
          meetingTitle: 'Sprint planning',
        },
      });

      expect(result.slackSuggestionId).toBe('suggestion_1');
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://comm.test/internal/slack/suggestions/blocker-ticket',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('PROJ-123'),
        }),
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
