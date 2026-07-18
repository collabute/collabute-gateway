import { resolveUserOrganizationId } from './resolve-user-organization';

function makeDrizzleMock(rows: Array<{ organizationId: string; role: string; createdAt: Date }>) {
  return {
    db: {
      select: () => ({
        from: () => ({
          where: () => Promise.resolve(rows),
        }),
      }),
    },
  };
}

describe('resolveUserOrganizationId', () => {
  it('returns null when the user has no memberships', async () => {
    const drizzle = makeDrizzleMock([]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBeNull();
  });

  it('returns the only organization when there is exactly one membership', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_1', role: 'member', createdAt: new Date('2026-01-01') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_1');
  });

  it('prefers owner over admin over member when multiple memberships exist', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_member', role: 'member', createdAt: new Date('2026-01-01') },
      { organizationId: 'org_owner', role: 'owner', createdAt: new Date('2026-01-02') },
      { organizationId: 'org_admin', role: 'admin', createdAt: new Date('2026-01-03') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_owner');
  });

  it('breaks ties between equal-role memberships using the oldest createdAt', async () => {
    const drizzle = makeDrizzleMock([
      { organizationId: 'org_newer', role: 'member', createdAt: new Date('2026-02-01') },
      { organizationId: 'org_older', role: 'member', createdAt: new Date('2026-01-01') },
    ]);
    const result = await resolveUserOrganizationId(drizzle as never, 'user_1');
    expect(result).toBe('org_older');
  });
});
