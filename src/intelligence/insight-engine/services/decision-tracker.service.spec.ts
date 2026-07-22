import { DecisionTrackerService } from './decision-tracker.service';

describe('DecisionTrackerService', () => {
  it('passes LIMIT as a graph integer for Memgraph compatibility', async () => {
    const runQuery = jest.fn().mockResolvedValue({ records: [] });
    const service = new DecisionTrackerService({
      isAvailable: () => true,
      runQuery,
    } as never);

    await service.listDecisions('org_1', { limit: 10 });

    const [, params] = runQuery.mock.calls[0] as [string, { limit: { toNumber(): number } }];
    expect(params.limit.toNumber()).toBe(10);
  });
});
