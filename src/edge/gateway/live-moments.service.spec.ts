import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { generateText } from 'ai';
import type { RequestUser } from '@/identity/session/types';
import { LIVE_MOMENTS_SYSTEM_PROMPT, LIVE_RECAP_SYSTEM_PROMPT } from './live-moments.logic';
import { LiveMomentsService, type LiveMomentsInput } from './live-moments.service';

jest.mock('ai', () => ({
  generateText: jest.fn(),
  Output: { object: jest.fn((options: unknown) => options) },
}));

const generateTextMock = generateText as jest.MockedFunction<typeof generateText>;

describe('LiveMomentsService', () => {
  const selectLimit = jest.fn();
  const drizzle = {
    db: {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            limit: selectLimit,
          })),
        })),
      })),
    },
  };
  const ai = {
    isAvailable: jest.fn(),
    getLanguageModel: jest.fn(),
  };
  const user = { id: 'user-1' } as RequestUser;
  const secretText = 'I will send the revised quote by Friday.';
  let service: LiveMomentsService;

  const input = (overrides: Partial<LiveMomentsInput> = {}): LiveMomentsInput => ({
    meetingId: 'm1',
    mode: 'moments',
    lines: [
      { speaker: 'Omid', isUser: false, text: 'Hi everyone, can you hear me?' },
      { speaker: 'Sara', isUser: false, text: secretText },
    ],
    newFrom: 1,
    alreadyShown: [],
    user,
    organizationId: 'org-1',
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    selectLimit.mockResolvedValue([{ id: 'm1' }]);
    ai.isAvailable.mockReturnValue(true);
    ai.getLanguageModel.mockResolvedValue({ modelId: 'model' });
    service = new LiveMomentsService(drizzle as never, ai as never);
  });

  it('returns empty arrays when the AI provider is not configured', async () => {
    ai.isAvailable.mockReturnValue(false);

    await expect(service.detect(input())).resolves.toEqual({ moments: [], recap: [] });
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it('asks for moments and returns the filtered result', async () => {
    generateTextMock.mockResolvedValue({
      output: {
        moments: [
          {
            kind: 'their_action',
            title: 'Sara sends the revised quote by Friday',
            speaker: 'Someone',
            quote: secretText,
            confidence: 0.92,
          },
          {
            kind: 'concern',
            title: 'Audio check',
            speaker: 'Omid',
            quote: 'Hi everyone, can you hear me?',
            confidence: 0.95,
          },
        ],
      },
    } as never);

    await expect(service.detect(input())).resolves.toEqual({
      moments: [
        {
          kind: 'their_action',
          title: 'Sara sends the revised quote by Friday',
          speaker: 'Sara',
          quote: secretText,
        },
      ],
      recap: [],
    });

    const call = generateTextMock.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(call.instructions).toBe(LIVE_MOMENTS_SYSTEM_PROMPT);
    expect(call.prompt).toContain('[context] Omid: Hi everyone');
    expect(call.prompt).toContain(`[NEW] Sara: ${secretText}`);
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    expect(ai.getLanguageModel).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ privacyMode: true }),
    );
  });

  it('routes recap mode to the recap prompt', async () => {
    generateTextMock.mockResolvedValue({
      output: { recap: [' Sara sends the revised quote by Friday ', ''] },
    } as never);

    await expect(service.detect(input({ mode: 'recap' }))).resolves.toEqual({
      moments: [],
      recap: ['Sara sends the revised quote by Friday'],
    });

    const call = generateTextMock.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(call.instructions).toBe(LIVE_RECAP_SYSTEM_PROMPT);
    expect(call.prompt).not.toContain('[NEW]');
    expect(call.prompt).not.toContain('[context]');
  });

  it('returns empty arrays on an LLM error without logging transcript text', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    generateTextMock.mockRejectedValue(new Error(`provider echoed: ${secretText}`));

    await expect(service.detect(input())).resolves.toEqual({ moments: [], recap: [] });

    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('meetingId=m1');
    expect(logged).not.toContain('revised quote');
    warn.mockRestore();
  });

  it('returns empty arrays when the call times out', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    generateTextMock.mockRejectedValue(
      Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
    );

    await expect(service.detect(input())).resolves.toEqual({ moments: [], recap: [] });
    expect(JSON.stringify(warn.mock.calls)).toContain('error=AbortError');
    warn.mockRestore();
  });

  it('returns empty arrays when the model gives no output', async () => {
    generateTextMock.mockResolvedValue({ output: undefined } as never);

    await expect(service.detect(input())).resolves.toEqual({ moments: [], recap: [] });
  });

  it('forbids a meeting the user cannot access', async () => {
    selectLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'm1' }]);

    await expect(service.detect(input())).rejects.toBeInstanceOf(ForbiddenException);
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it('returns not found when the meeting is missing', async () => {
    selectLimit.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await expect(service.detect(input())).rejects.toBeInstanceOf(NotFoundException);
  });
});
