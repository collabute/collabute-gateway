import { fillWeeklySignups, summarizeMoney } from './platform-admin.summary';

describe('summarizeMoney', () => {
  it('counts active paid seats and ignores free or canceled rows', () => {
    const summary = summarizeMoney([
      {
        organizationId: 'org_north',
        organizationName: 'North',
        tier: 'small_teams',
        interval: 'monthly',
        seats: 3,
        status: 'active',
      },
      {
        organizationId: 'org_south',
        organizationName: 'South',
        tier: 'big_teams',
        interval: 'annual',
        seats: 2,
        status: 'trialing',
      },
      {
        organizationId: 'org_free',
        organizationName: 'Free',
        tier: 'free',
        interval: 'monthly',
        seats: 1,
        status: 'active',
      },
      {
        organizationId: 'org_canceled',
        organizationName: 'Canceled',
        tier: 'small_teams',
        interval: 'monthly',
        seats: 4,
        status: 'canceled',
      },
    ]);

    expect(summary.payingWorkspaces).toBe(2);
    expect(summary.seats).toBe(8);
    expect(summary.workspaces[0]?.name).toBe('South');
    expect(summary.workspaces.find((workspace) => workspace.name === 'South')?.seats).toBe(5);
    expect(summary.monthlyCents).toBe(3 * 2_400 + 5 * Math.round(29_900 / 12));
  });
});

describe('fillWeeklySignups', () => {
  it('returns eight weeks and fills missing weeks with zero', () => {
    const trend = fillWeeklySignups(
      [{ week: '2026-09-28', count: 4 }],
      new Date('2026-10-02T12:00:00.000Z'),
    );

    expect(trend).toHaveLength(8);
    expect(trend.at(-1)).toEqual({ week: '2026-09-28', signups: 4 });
    expect(trend[0]?.signups).toBe(0);
  });
});
