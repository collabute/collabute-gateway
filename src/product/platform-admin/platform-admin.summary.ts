import { isPaidStatus } from '@/commerce/billing/billing-status';
import {
  getMinimumSeatQuantity,
  normalizeBillingTier,
  type BillingTier,
} from '@/commerce/billing/billing.types';

const MONTHLY_CENTS: Record<Exclude<BillingTier, 'free'>, { monthly: number; annual: number }> = {
  small_teams: { monthly: 2_400, annual: Math.round(19_900 / 12) },
  big_teams: { monthly: 3_600, annual: Math.round(29_900 / 12) },
};

export interface BillingSnapshot {
  organizationId: string;
  organizationName: string;
  tier: string;
  interval: string | null;
  seats: number | null;
  status: string | null;
}

export interface MoneyWorkspace {
  id: string;
  name: string;
  tier: 'Pro' | 'Business';
  interval: 'monthly' | 'annual';
  seats: number;
  monthlyCents: number;
}

export interface MoneySummary {
  payingWorkspaces: number;
  seats: number;
  monthlyCents: number;
  tiers: Array<{
    tier: 'Pro' | 'Business';
    workspaces: number;
    seats: number;
    monthlyCents: number;
  }>;
  workspaces: MoneyWorkspace[];
}

const TIER_LABEL = {
  small_teams: 'Pro',
  big_teams: 'Business',
} as const;

export function summarizeMoney(rows: BillingSnapshot[]): MoneySummary {
  const workspaces: MoneyWorkspace[] = [];

  for (const row of rows) {
    if (!isPaidStatus(row.status)) continue;
    const tier = normalizeBillingTier(row.tier);
    if (!tier || tier === 'free') continue;

    const interval = row.interval === 'annual' ? 'annual' : 'monthly';
    const seats = Math.max(row.seats ?? 0, getMinimumSeatQuantity(tier));
    const monthlyCents = MONTHLY_CENTS[tier][interval] * seats;
    workspaces.push({
      id: row.organizationId,
      name: row.organizationName,
      tier: TIER_LABEL[tier],
      interval,
      seats,
      monthlyCents,
    });
  }

  workspaces.sort((left, right) => right.monthlyCents - left.monthlyCents);

  const tiers = (['Pro', 'Business'] as const).map((label) => {
    const matching = workspaces.filter((workspace) => workspace.tier === label);
    return {
      tier: label,
      workspaces: matching.length,
      seats: matching.reduce((sum, workspace) => sum + workspace.seats, 0),
      monthlyCents: matching.reduce((sum, workspace) => sum + workspace.monthlyCents, 0),
    };
  });

  return {
    payingWorkspaces: workspaces.length,
    seats: workspaces.reduce((sum, workspace) => sum + workspace.seats, 0),
    monthlyCents: workspaces.reduce((sum, workspace) => sum + workspace.monthlyCents, 0),
    tiers,
    workspaces,
  };
}

export interface SignupWeek {
  week: string;
  count: number;
}

export function fillWeeklySignups(
  rows: SignupWeek[],
  now: Date,
): Array<{ week: string; signups: number }> {
  const counts = new Map(rows.map((row) => [row.week, row.count]));
  const current = startOfUtcWeek(now);
  const weeks: Array<{ week: string; signups: number }> = [];

  for (let index = 7; index >= 0; index -= 1) {
    const week = new Date(current);
    week.setUTCDate(current.getUTCDate() - index * 7);
    const key = week.toISOString().slice(0, 10);
    weeks.push({ week: key, signups: counts.get(key) ?? 0 });
  }

  return weeks;
}

function startOfUtcWeek(date: Date): Date {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = start.getUTCDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  start.setUTCDate(start.getUTCDate() - mondayOffset);
  return start;
}
