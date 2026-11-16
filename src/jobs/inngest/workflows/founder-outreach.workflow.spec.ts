import { createFounderOutreachWorkflow } from './founder-outreach.workflow';

const welcomeEmail = {
  kind: 'transactional',
  dedupeKey: 'founder-welcome:user_1',
  userId: 'user_1',
};
const followUpEmail = {
  kind: 'transactional',
  dedupeKey: 'founder-follow-up:user_1',
  userId: 'user_1',
};

function run(founderOutreach: { buildWelcome: jest.Mock; buildFollowUp: jest.Mock }) {
  const fn = createFounderOutreachWorkflow({ founderOutreach: founderOutreach as never });
  const step = {
    run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()),
    sleep: jest.fn().mockResolvedValue(undefined),
    sendEvent: jest.fn().mockResolvedValue(undefined),
  };
  const result = (fn as unknown as { fn: (args: unknown) => Promise<unknown> }).fn({
    event: { name: 'lifecycle/founder-outreach.start', data: { userId: 'user_1' } },
    step,
  });
  return { result, step };
}

describe('createFounderOutreachWorkflow', () => {
  it('sends the welcome after 10 minutes and the follow-up after 3 days', async () => {
    const founderOutreach = {
      buildWelcome: jest.fn().mockResolvedValue({ email: welcomeEmail }),
      buildFollowUp: jest.fn().mockResolvedValue({ email: followUpEmail }),
    };
    const { result, step } = run(founderOutreach);

    await expect(result).resolves.toEqual({ welcome: 'sent', followUp: 'sent' });
    expect(step.sleep.mock.calls.map((call) => call[1])).toEqual(['10m', '3d']);
    expect(step.sendEvent).toHaveBeenNthCalledWith(1, 'send-welcome', {
      name: 'notification/email.send',
      data: welcomeEmail,
    });
    expect(step.sendEvent).toHaveBeenNthCalledWith(2, 'send-follow-up', {
      name: 'notification/email.send',
      data: followUpEmail,
    });
  });

  it('skips the follow-up when the user has been active', async () => {
    const founderOutreach = {
      buildWelcome: jest.fn().mockResolvedValue({ email: welcomeEmail }),
      buildFollowUp: jest.fn().mockResolvedValue({ skipped: 'active' }),
    };
    const { result, step } = run(founderOutreach);

    await expect(result).resolves.toEqual({ welcome: 'sent', followUp: 'active' });
    expect(step.sendEvent).toHaveBeenCalledTimes(1);
  });

  it('stops before the follow-up when the welcome was skipped', async () => {
    const founderOutreach = {
      buildWelcome: jest.fn().mockResolvedValue({ skipped: 'user_not_found' }),
      buildFollowUp: jest.fn(),
    };
    const { result, step } = run(founderOutreach);

    await expect(result).resolves.toEqual({ welcome: 'user_not_found' });
    expect(step.sendEvent).not.toHaveBeenCalled();
    expect(founderOutreach.buildFollowUp).not.toHaveBeenCalled();
  });
});
