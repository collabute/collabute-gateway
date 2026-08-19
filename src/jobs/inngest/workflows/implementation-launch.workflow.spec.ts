import { createImplementationLaunchWorkflow } from './implementation-launch.workflow';

describe('createImplementationLaunchWorkflow', () => {
  it('launches the approved proposal from the event payload', async () => {
    const launchApprovedProposal = jest.fn().mockResolvedValue({ runId: 'run_1' });
    const fn = createImplementationLaunchWorkflow({
      launchService: { launchApprovedProposal } as never,
    });
    const step = { run: jest.fn(async (_name: string, cb: () => Promise<unknown>) => cb()) };

    const result = await (
      fn as unknown as { fn: (args: unknown) => Promise<unknown> }
    ).fn({
      event: {
        name: 'implementation/launch.requested',
        data: { proposalId: 'prop_1', organizationId: 'org_1' },
      },
      step,
    });

    expect(launchApprovedProposal).toHaveBeenCalledWith({
      proposalId: 'prop_1',
      organizationId: 'org_1',
    });
    expect(result).toEqual({ runId: 'run_1' });
  });
});
