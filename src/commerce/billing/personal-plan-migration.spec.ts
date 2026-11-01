import {
  classifyOrg,
  formatMigrationTable,
  planPersonalPlanMigration,
  type ExistingUserBilling,
  type MigrationChange,
  type MigrationOrg,
} from './personal-plan-migration';

const NOW = new Date('2026-11-01T00:00:00.000Z');
const RENEWAL = new Date('2026-11-20T00:00:00.000Z');
const GRANT_END = new Date('2027-03-15T00:00:00.000Z');
const PRICES = { pro: 'price_pro', ultra: 'price_ultra' };

const payingOrg: MigrationOrg = {
  organizationId: 'org_paying',
  name: 'Paying Co',
  members: [
    { userId: 'u_owner', email: 'owner@paying.test', role: 'owner' },
    { userId: 'u_admin', email: 'admin@paying.test', role: 'admin' },
    { userId: 'u_member', email: 'member@paying.test', role: 'member' },
  ],
  billing: {
    tier: 'small_teams',
    status: 'active',
    stripeCustomerId: 'cus_paying',
    stripeSubscriptionId: 'sub_paying',
  },
  subscription: {
    id: 'sub_paying',
    status: 'active',
    customerId: 'cus_paying',
    customerEmail: 'owner@paying.test',
    currentPeriodEnd: RENEWAL,
    scheduleId: null,
  },
  grant: null,
};

const grantOrg: MigrationOrg = {
  organizationId: 'org_grant',
  name: 'Startup Co',
  members: [
    { userId: 'u_founder', email: 'founder@startup.test', role: 'owner' },
    { userId: 'u_engineer', email: 'eng@startup.test', role: 'member' },
  ],
  billing: null,
  subscription: null,
  grant: {
    applicationId: 'grant_1',
    promotionCodeId: 'promo_grant',
    promotionCodeActive: true,
    endsAt: GRANT_END,
  },
};

const freeOrg: MigrationOrg = {
  organizationId: 'org_free',
  name: 'Free Co',
  members: [
    { userId: 'u_free_a', email: 'a@free.test', role: 'owner' },
    { userId: 'u_free_b', email: 'b@free.test', role: 'member' },
  ],
  billing: { tier: 'free', status: null, stripeCustomerId: null, stripeSubscriptionId: null },
  subscription: null,
  grant: null,
};

function plan(existing: ExistingUserBilling[] = [], orgs = [payingOrg, grantOrg, freeOrg]) {
  return planPersonalPlanMigration({ orgs, existing, prices: PRICES, now: NOW });
}

function userChange(changes: MigrationChange[], userId: string) {
  const change = changes.find((c) => c.kind === 'user_billing' && c.userId === userId);
  if (!change || change.kind !== 'user_billing') throw new Error(`no change for ${userId}`);
  return change;
}

/** What --apply would write, as the rows a re-run would read back. */
function applied(changes: MigrationChange[]): ExistingUserBilling[] {
  return changes.flatMap((change) =>
    change.kind === 'user_billing' ? [{ userId: change.userId, ...change.values }] : [],
  );
}

describe('personal plans migration (dry run)', () => {
  it('classifies the orgs', () => {
    expect(classifyOrg(payingOrg)).toBe('paying');
    expect(classifyOrg(grantOrg)).toBe('startup_grant');
    expect(classifyOrg(freeOrg)).toBe('free');
  });

  describe('paying small_teams org with 3 members', () => {
    const changes = plan();

    it('keeps the owner on their Stripe customer and subscription, Pro from renewal', () => {
      expect(userChange(changes, 'u_owner')).toMatchObject({
        action: 'create',
        values: {
          currentTier: 'pro',
          status: 'active',
          stripeCustomerId: 'cus_paying',
          stripeSubscriptionId: 'sub_paying',
          currentPeriodEnd: RENEWAL,
          pendingTier: 'pro',
          pendingEffectiveAt: RENEWAL,
          compTier: null,
          compUntil: null,
        },
      });
    });

    it('schedules the subscription to become flat Pro, quantity 1, at renewal', () => {
      expect(changes).toContainEqual({
        kind: 'subscription_schedule',
        action: 'create',
        organizationId: 'org_paying',
        subscriptionId: 'sub_paying',
        userId: 'u_owner',
        email: 'owner@paying.test',
        fromTier: 'small_teams',
        toTier: 'pro',
        toPriceId: 'price_pro',
        effectiveAt: RENEWAL,
        note: 'switch to flat plan at renewal, quantity 1',
      });
    });

    it.each(['u_admin', 'u_member'])('gives %s free plus Pro for 30 days', (userId) => {
      expect(userChange(changes, userId)).toMatchObject({
        action: 'create',
        values: {
          currentTier: 'free',
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          compTier: 'pro',
          compUntil: new Date('2026-12-01T00:00:00.000Z'),
        },
      });
    });

    it('maps big_teams to Ultra', () => {
      const big = plan([], [{ ...payingOrg, billing: { ...payingOrg.billing!, tier: 'big_teams' } }]);
      expect(userChange(big, 'u_owner').values.currentTier).toBe('ultra');
      expect(big).toContainEqual(
        expect.objectContaining({ kind: 'subscription_schedule', toTier: 'ultra', toPriceId: 'price_ultra' }),
      );
    });
  });

  describe('startup-grant org', () => {
    const changes = plan();

    it.each(['u_founder', 'u_engineer'])('gives %s Pro until the grant ends', (userId) => {
      expect(userChange(changes, userId)).toMatchObject({
        action: 'create',
        values: { currentTier: 'free', compTier: 'pro', compUntil: GRANT_END },
      });
    });

    it('deactivates the grant promotion code', () => {
      expect(changes).toContainEqual({
        kind: 'promotion_code',
        action: 'deactivate',
        organizationId: 'org_grant',
        promotionCodeId: 'promo_grant',
        note: 'startup grant code',
      });
    });

    it('flags a grant org that still has a live subscription for review', () => {
      const withSub = plan([], [
        { ...grantOrg, subscription: { ...payingOrg.subscription!, id: 'sub_grant' } },
      ]);
      expect(withSub).toContainEqual(
        expect.objectContaining({ kind: 'review', organizationId: 'org_grant' }),
      );
      expect(withSub.some((c) => c.kind === 'subscription_schedule')).toBe(false);
    });
  });

  describe('free org', () => {
    it.each(['u_free_a', 'u_free_b'])('gives %s a free row', (userId) => {
      expect(userChange(plan(), userId)).toMatchObject({
        action: 'create',
        values: { currentTier: 'free', compTier: null, compUntil: null, stripeSubscriptionId: null },
      });
    });
  });

  it('changes every user exactly once', () => {
    const users = plan().filter((c) => c.kind === 'user_billing');
    expect(users).toHaveLength(7);
  });

  it('is safe to re-run', () => {
    const first = plan();
    const scheduled = {
      ...payingOrg,
      subscription: { ...payingOrg.subscription!, scheduleId: 'sub_sched_1' },
    };
    const inactiveGrant = { ...grantOrg, grant: { ...grantOrg.grant!, promotionCodeActive: false } };
    const later = new Date('2026-12-20T00:00:00.000Z');

    const second = planPersonalPlanMigration({
      orgs: [scheduled, inactiveGrant, freeOrg],
      existing: applied(first),
      prices: PRICES,
      now: later,
    });

    expect(second.filter((c) => c.kind === 'user_billing').map((c) => c.action)).toEqual(
      Array(7).fill('unchanged'),
    );
    expect(second).toContainEqual(
      expect.objectContaining({ kind: 'subscription_schedule', action: 'skip' }),
    );
    expect(second).toContainEqual(
      expect.objectContaining({ kind: 'promotion_code', action: 'skip' }),
    );
  });

  it('never shortens a longer existing comp', () => {
    const changes = plan([
      {
        userId: 'u_engineer',
        currentTier: 'free',
        status: null,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        currentPeriodEnd: null,
        pendingTier: null,
        pendingEffectiveAt: null,
        compTier: 'ultra',
        compUntil: new Date('2028-01-01T00:00:00.000Z'),
      },
    ]);
    expect(userChange(changes, 'u_engineer')).toMatchObject({
      action: 'unchanged',
      values: { compTier: 'ultra', compUntil: new Date('2028-01-01T00:00:00.000Z') },
    });
  });

  it('prints a table of every change', () => {
    const table = formatMigrationTable(plan());
    const lines = table.split('\n');
    expect(lines[0]).toMatch(/^kind\s+\| action\s+\| org\s+\| user\s+\| details$/);
    expect(lines).toHaveLength(2 + 7 + 2);
    expect(table).toContain('owner@paying.test');
    expect(table).toContain('sub_paying small_teams -> pro (price_pro) at 2026-11-20');
    expect(table).toContain('promo_grant: startup grant code');
  });
});
