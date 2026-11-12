import { DecisionTrackerService } from './decision-tracker.service';

describe('DecisionTrackerService', () => {
  const decision = {
    id: 'dec_1',
    title: 'Ship Friday',
    description: 'Release on Friday',
    decisionType: 'release',
    madeAt: '2026-11-10T10:00:00.000Z',
    madeBy: 'Ada',
    sourceId: 'mtg_1',
    meetingTitle: 'Weekly',
  };

  it('reads decisions from the store with the limit and links the source meeting', async () => {
    const organizationDecisions = jest.fn().mockResolvedValue([decision]);
    const service = new DecisionTrackerService({
      organizationDecisions,
    } as never);

    const result = await service.listDecisions('org_1', { limit: 10 });

    expect(organizationDecisions).toHaveBeenCalledWith({
      organizationId: 'org_1',
      limit: 10,
    });
    expect(result).toEqual([
      expect.objectContaining({
        id: 'dec_1',
        status: 'orphaned',
        meetingId: 'mtg_1',
        meetingTitle: 'Weekly',
        madeBy: 'Ada',
      }),
    ]);
  });

  it('does not claim a meeting when the decision came from elsewhere', async () => {
    const service = new DecisionTrackerService({
      organizationDecisions: jest
        .fn()
        .mockResolvedValue([{ ...decision, sourceId: 'slack_1', meetingTitle: null }]),
    } as never);

    const [result] = await service.listDecisions('org_1');
    expect(result.meetingId).toBeNull();
  });

  it('returns an empty list when the store fails', async () => {
    const service = new DecisionTrackerService({
      organizationDecisions: jest.fn().mockRejectedValue(new Error('pg down')),
    } as never);

    await expect(service.listDecisions('org_1')).resolves.toEqual([]);
  });

  it('passes the user through so only decisions they can see are listed', async () => {
    const organizationDecisions = jest.fn().mockResolvedValue([]);
    const service = new DecisionTrackerService({ organizationDecisions } as never);

    await service.listDecisions('org_1', { userId: 'user_1' });

    expect(organizationDecisions).toHaveBeenCalledWith({
      organizationId: 'org_1',
      userId: 'user_1',
      limit: 50,
    });
  });
});
