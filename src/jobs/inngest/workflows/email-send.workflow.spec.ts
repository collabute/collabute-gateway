import { createEmailSendWorkflow } from './email-send.workflow';

describe('createEmailSendWorkflow', () => {
  function makeStep(claimResult: { claimed: boolean; logId?: string }) {
    return {
      run: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
    };
  }

  it('skips sending when the dedupe slot was not claimed', async () => {
    const sender = {
      isSenderConfigured: jest.fn().mockReturnValue(true),
      claimDedupeSlot: jest.fn().mockResolvedValue({ claimed: false }),
      renderAndSend: jest.fn(),
      markSendFailed: jest.fn(),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    await (fn as unknown as { fn: (args: unknown) => Promise<unknown> }).fn({
      event: { name: 'notification/email.send', data: eventData },
      step,
    });

    expect(sender.claimDedupeSlot).toHaveBeenCalledWith(eventData);
    expect(sender.renderAndSend).not.toHaveBeenCalled();
  });

  it('skips without claiming a dedupe slot when the sender is not configured', async () => {
    const sender = {
      isSenderConfigured: jest.fn().mockReturnValue(false),
      claimDedupeSlot: jest.fn(),
      renderAndSend: jest.fn(),
      markSendFailed: jest.fn(),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    const result = await (
      fn as unknown as { fn: (args: unknown) => Promise<unknown> }
    ).fn({
      event: { name: 'notification/email.send', data: eventData },
      step,
    });

    expect(result).toEqual({ skipped: 'sender_not_configured' });
    // Re-emitting after configuration is fixed must still be able to claim
    // the slot, so this path must never touch the dedupe table.
    expect(sender.claimDedupeSlot).not.toHaveBeenCalled();
    expect(sender.renderAndSend).not.toHaveBeenCalled();
  });

  it('sends when the dedupe slot was claimed', async () => {
    const sender = {
      isSenderConfigured: jest.fn().mockReturnValue(true),
      claimDedupeSlot: jest.fn().mockResolvedValue({ claimed: true, logId: 'log_1' }),
      renderAndSend: jest.fn().mockResolvedValue(undefined),
      markSendFailed: jest.fn(),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    await (fn as unknown as { fn: (args: unknown) => Promise<unknown> }).fn({
      event: { name: 'notification/email.send', data: eventData },
      step,
    });

    expect(sender.renderAndSend).toHaveBeenCalledWith(eventData, 'log_1');
  });

  it('marks the log failed via onFailure once retries are exhausted', async () => {
    const sender = {
      claimDedupeSlot: jest.fn(),
      renderAndSend: jest.fn(),
      markSendFailed: jest.fn().mockResolvedValue(undefined),
    };
    const fn = createEmailSendWorkflow({ sender: sender as never });

    const eventData = {
      kind: 'notification',
      dedupeKey: 'notification:user_1:TRANSCRIPT_READY:meeting_1',
      userId: 'user_1',
      title: 'Weekly sync',
    };

    // Inngest's real onFailure payload shape: event.data.event is the
    // ORIGINAL {name, data} event that triggered the function.
    //
    // NOTE: `InngestFunction` stores the configured `onFailure` handler on
    // the instance field `onFailureFn` (verified against the compiled
    // node_modules/inngest/components/InngestFunction.cjs, which assigns
    // `this.onFailureFn = this.opts.onFailure` — there is no `onFailure`
    // property on the instance itself), so the test reaches into that
    // field rather than `.onFailure`.
    await (fn as unknown as {
      onFailureFn: (args: {
        event: { data: { event: { name: string; data: typeof eventData } } };
        error: Error;
      }) => Promise<unknown>;
    }).onFailureFn({
      event: { data: { event: { name: 'notification/email.send', data: eventData } } },
      error: new Error('rate limited'),
    });

    expect(sender.markSendFailed).toHaveBeenCalledWith(eventData.dedupeKey, 'rate limited');
  });
});
