import {
  isPersonalTierAtLeast,
  normalizeBillingTier,
  normalizePersonalTier,
  personalTierForOrgTier,
  type PaidPersonalTier,
  type PersonalTier,
} from './billing.types';

/**
 * Plans the move from organization (seat) billing to personal plans. Pure:
 * scripts/billing/migrate-to-personal-plans.ts gathers the inputs from the
 * database and Stripe, prints this plan, and applies it only with --apply.
 *
 * - Free orgs: every member gets a free user_billing row.
 * - Paying orgs: the subscription owner keeps their Stripe customer and
 *   subscription, which is scheduled to become the flat plan at renewal
 *   (small_teams -> pro, big_teams -> ultra, quantity 1). Every other member
 *   gets free plus a complimentary Pro for 30 days.
 * - Startup-grant orgs: every member gets a complimentary Pro until the
 *   grant's original end, and the grant's promotion code is deactivated.
 *
 * Safe to re-run: existing rows are compared field by field, comps are never
 * shortened or re-extended, and subscriptions that already have a schedule
 * are skipped.
 */

export const PAYING_MEMBER_COMP_DAYS = 30;
export const STARTUP_GRANT_MONTHS = 12;

const LIVE_ORG_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due']);

export interface MigrationMember {
  userId: string;
  email: string;
  role: string;
}

export interface MigrationSubscription {
  id: string;
  status: string;
  customerId: string;
  customerEmail: string | null;
  currentPeriodEnd: Date | null;
  scheduleId: string | null;
}

export interface MigrationGrant {
  applicationId: string;
  promotionCodeId: string | null;
  /** null when Stripe could not be asked (dry run without a key). */
  promotionCodeActive: boolean | null;
  endsAt: Date;
}

export interface MigrationOrg {
  organizationId: string;
  name: string;
  members: MigrationMember[];
  billing: {
    tier: string;
    status: string | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
  } | null;
  subscription: MigrationSubscription | null;
  grant: MigrationGrant | null;
}

export interface ExistingUserBilling {
  userId: string;
  currentTier: string;
  status: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  pendingTier: string | null;
  pendingEffectiveAt: Date | null;
  compTier: string | null;
  compUntil: Date | null;
}

export interface UserBillingValues {
  currentTier: PersonalTier;
  status: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  pendingTier: PersonalTier | null;
  pendingEffectiveAt: Date | null;
  compTier: PersonalTier | null;
  compUntil: Date | null;
}

export type MigrationChange =
  | {
      kind: 'user_billing';
      action: 'create' | 'update' | 'unchanged';
      userId: string;
      email: string;
      organizationId: string;
      values: UserBillingValues;
      /** Columns that differ from the existing row (all of them on create). */
      changedFields: Array<keyof UserBillingValues>;
      note: string;
    }
  | {
      kind: 'subscription_schedule';
      action: 'create' | 'skip';
      organizationId: string;
      subscriptionId: string;
      userId: string;
      email: string;
      fromTier: string;
      toTier: 'pro' | 'ultra';
      toPriceId: string | null;
      effectiveAt: Date | null;
      note: string;
    }
  | {
      kind: 'promotion_code';
      action: 'deactivate' | 'skip';
      organizationId: string;
      promotionCodeId: string;
      note: string;
    }
  | { kind: 'review'; organizationId: string; note: string };

export type OrgClassification = 'free' | 'paying' | 'startup_grant';

export function classifyOrg(org: MigrationOrg): OrgClassification {
  if (org.grant) return 'startup_grant';
  const tier = normalizeBillingTier(org.billing?.tier);
  const subscription = org.subscription;
  if (
    tier &&
    tier !== 'free' &&
    subscription &&
    LIVE_ORG_SUBSCRIPTION_STATUSES.has(subscription.status)
  ) {
    return 'paying';
  }
  return 'free';
}

/** The member who pays: matches the Stripe customer email, else the owner, else an admin. */
export function findSubscriptionOwner(org: MigrationOrg): MigrationMember | null {
  const customerEmail = org.subscription?.customerEmail?.trim().toLowerCase();
  if (customerEmail) {
    const byEmail = org.members.find((m) => m.email.trim().toLowerCase() === customerEmail);
    if (byEmail) return byEmail;
  }
  return (
    org.members.find((m) => m.role === 'owner') ??
    org.members.find((m) => m.role === 'admin') ??
    org.members[0] ??
    null
  );
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

interface DesiredComp {
  tier: PersonalTier;
  until: Date;
  /** Fixed end (grant) vs relative (now + 30 days, must not re-extend on re-run). */
  fixed: boolean;
}

interface DesiredUser {
  userId: string;
  email: string;
  organizationId: string;
  notes: string[];
  subscription: {
    tier: PaidPersonalTier;
    status: string;
    customerId: string;
    subscriptionId: string;
    currentPeriodEnd: Date | null;
  } | null;
  comp: DesiredComp | null;
}

function betterComp(a: DesiredComp | null, b: DesiredComp | null): DesiredComp | null {
  if (!a) return b;
  if (!b) return a;
  if (a.tier !== b.tier) return isPersonalTierAtLeast(a.tier, b.tier) ? a : b;
  return a.until >= b.until ? a : b;
}

export function planPersonalPlanMigration(input: {
  orgs: MigrationOrg[];
  existing: ExistingUserBilling[];
  prices: { pro?: string; ultra?: string };
  now: Date;
}): MigrationChange[] {
  const { now } = input;
  const existingByUser = new Map(input.existing.map((row) => [row.userId, row]));
  const desired = new Map<string, DesiredUser>();
  const changes: MigrationChange[] = [];

  const desire = (org: MigrationOrg, member: MigrationMember): DesiredUser => {
    let entry = desired.get(member.userId);
    if (!entry) {
      entry = {
        userId: member.userId,
        email: member.email,
        organizationId: org.organizationId,
        notes: [],
        subscription: null,
        comp: null,
      };
      desired.set(member.userId, entry);
    }
    return entry;
  };

  const orgs = [...input.orgs].sort((a, b) => a.organizationId.localeCompare(b.organizationId));
  for (const org of orgs) {
    const classification = classifyOrg(org);
    if (org.members.length === 0) {
      changes.push({ kind: 'review', organizationId: org.organizationId, note: 'no members' });
      continue;
    }

    if (classification === 'free') {
      for (const member of org.members) desire(org, member).notes.push(`free org ${org.name}`);
      continue;
    }

    if (classification === 'startup_grant') {
      const grant = org.grant!;
      for (const member of org.members) {
        const entry = desire(org, member);
        entry.comp = betterComp(entry.comp, { tier: 'pro', until: grant.endsAt, fixed: true });
        entry.notes.push(
          `startup grant ${org.name} until ${grant.endsAt.toISOString().slice(0, 10)}`,
        );
      }
      if (grant.promotionCodeId) {
        const inactive = grant.promotionCodeActive === false;
        changes.push({
          kind: 'promotion_code',
          action: inactive ? 'skip' : 'deactivate',
          organizationId: org.organizationId,
          promotionCodeId: grant.promotionCodeId,
          note: inactive ? 'already inactive' : 'startup grant code',
        });
      }
      if (org.subscription && LIVE_ORG_SUBSCRIPTION_STATUSES.has(org.subscription.status)) {
        changes.push({
          kind: 'review',
          organizationId: org.organizationId,
          note: `startup-grant org still has live subscription ${org.subscription.id} (${org.subscription.status}); left unchanged`,
        });
      }
      continue;
    }

    // Paying org.
    const subscription = org.subscription!;
    const orgTier = normalizeBillingTier(org.billing?.tier) ?? 'small_teams';
    const toTier = personalTierForOrgTier(orgTier) === 'ultra' ? 'ultra' : 'pro';
    const owner = findSubscriptionOwner(org);
    if (!owner) {
      changes.push({ kind: 'review', organizationId: org.organizationId, note: 'no owner found' });
      continue;
    }

    for (const member of org.members) {
      const entry = desire(org, member);
      if (member.userId === owner.userId) {
        entry.subscription = {
          tier: toTier,
          status: subscription.status,
          customerId: subscription.customerId,
          subscriptionId: subscription.id,
          currentPeriodEnd: subscription.currentPeriodEnd,
        };
        entry.organizationId = org.organizationId;
        entry.notes.push(`pays for ${org.name}; ${orgTier} -> ${toTier} at renewal`);
      } else {
        entry.comp = betterComp(entry.comp, {
          tier: 'pro',
          until: new Date(now.getTime() + PAYING_MEMBER_COMP_DAYS * 24 * 60 * 60 * 1000),
          fixed: false,
        });
        entry.notes.push(
          `member of paying org ${org.name}: Pro for ${PAYING_MEMBER_COMP_DAYS} days`,
        );
      }
    }

    const toPriceId = input.prices[toTier] ?? null;
    const hasSchedule = Boolean(subscription.scheduleId);
    changes.push({
      kind: 'subscription_schedule',
      action: hasSchedule || !toPriceId ? 'skip' : 'create',
      organizationId: org.organizationId,
      subscriptionId: subscription.id,
      userId: owner.userId,
      email: owner.email,
      fromTier: orgTier,
      toTier,
      toPriceId,
      effectiveAt: subscription.currentPeriodEnd,
      note: hasSchedule
        ? `already has schedule ${subscription.scheduleId}`
        : toPriceId
          ? 'switch to flat plan at renewal, quantity 1'
          : `no price configured for ${toTier}`,
    });
  }

  const userChanges: MigrationChange[] = [];
  for (const entry of desired.values()) {
    const existing = existingByUser.get(entry.userId) ?? null;
    const values = desiredValues(entry, existing, changes);
    const changedFields = diffValues(values, existing);
    userChanges.push({
      kind: 'user_billing',
      action: !existing ? 'create' : changedFields.length > 0 ? 'update' : 'unchanged',
      userId: entry.userId,
      email: entry.email,
      organizationId: entry.organizationId,
      values,
      changedFields,
      note: entry.notes.join('; '),
    });
  }
  userChanges.sort((a, b) =>
    a.kind === 'user_billing' && b.kind === 'user_billing'
      ? a.organizationId.localeCompare(b.organizationId) || a.email.localeCompare(b.email)
      : 0,
  );

  return [...userChanges, ...changes];
}

function desiredValues(
  entry: DesiredUser,
  existing: ExistingUserBilling | null,
  changes: MigrationChange[],
): UserBillingValues {
  const base: UserBillingValues = {
    currentTier: normalizePersonalTier(existing?.currentTier) ?? 'free',
    status: existing?.status ?? null,
    stripeCustomerId: existing?.stripeCustomerId ?? null,
    stripeSubscriptionId: existing?.stripeSubscriptionId ?? null,
    currentPeriodEnd: existing?.currentPeriodEnd ?? null,
    pendingTier: normalizePersonalTier(existing?.pendingTier),
    pendingEffectiveAt: existing?.pendingEffectiveAt ?? null,
    compTier: normalizePersonalTier(existing?.compTier),
    compUntil: existing?.compUntil ?? null,
  };

  if (entry.subscription) {
    const sub = entry.subscription;
    const ownsAnother =
      existing?.stripeSubscriptionId && existing.stripeSubscriptionId !== sub.subscriptionId;
    if (ownsAnother) {
      changes.push({
        kind: 'review',
        organizationId: entry.organizationId,
        note: `${entry.email} already has personal subscription ${existing!.stripeSubscriptionId}; org subscription ${sub.subscriptionId} not attached`,
      });
    } else {
      base.currentTier = sub.tier;
      base.status = sub.status;
      base.stripeCustomerId = sub.customerId;
      base.stripeSubscriptionId = sub.subscriptionId;
      base.currentPeriodEnd = sub.currentPeriodEnd;
      base.pendingTier = sub.tier;
      base.pendingEffectiveAt = sub.currentPeriodEnd;
    }
  }

  const comp = entry.comp;
  if (comp) {
    const existingTier = normalizePersonalTier(existing?.compTier);
    const existingUntil = existing?.compUntil ?? null;
    // A relative comp (now + 30 days) is granted once: a re-run, even after it
    // lapsed, must not grant it again. A fixed comp (grant end) only moves later.
    const existingCovers =
      Boolean(existingTier && existingUntil) &&
      isPersonalTierAtLeast(existingTier!, comp.tier) &&
      (comp.fixed ? existingUntil! >= comp.until : true);
    if (!existingCovers) {
      base.compTier = comp.tier;
      base.compUntil = comp.until;
    }
  }

  return base;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  return (a ?? null) === (b ?? null);
}

function diffValues(
  values: UserBillingValues,
  existing: ExistingUserBilling | null,
): Array<keyof UserBillingValues> {
  const keys = Object.keys(values) as Array<keyof UserBillingValues>;
  if (!existing) return keys;
  return keys.filter((key) => !sameValue(values[key], existing[key]));
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

/** A plain-text table of every change, for the script's output. */
export function formatMigrationTable(changes: MigrationChange[]): string {
  const header = ['kind', 'action', 'org', 'user', 'details'];
  const rows = changes.map((change) => {
    switch (change.kind) {
      case 'user_billing': {
        const v = change.values;
        const details = [
          `tier=${v.currentTier}`,
          v.compTier ? `comp=${v.compTier} until ${cell(v.compUntil)}` : null,
          v.stripeSubscriptionId ? `sub=${v.stripeSubscriptionId}` : null,
          v.pendingTier ? `pending=${v.pendingTier} at ${cell(v.pendingEffectiveAt)}` : null,
          change.action === 'update' ? `changed=${change.changedFields.join(',')}` : null,
          change.note ? `(${change.note})` : null,
        ].filter(Boolean);
        return [
          'user_billing',
          change.action,
          change.organizationId,
          change.email,
          details.join(' '),
        ];
      }
      case 'subscription_schedule':
        return [
          'subscription',
          change.action,
          change.organizationId,
          change.email,
          `${change.subscriptionId} ${change.fromTier} -> ${change.toTier} (${cell(change.toPriceId)}) at ${cell(change.effectiveAt)}: ${change.note}`,
        ];
      case 'promotion_code':
        return [
          'promo_code',
          change.action,
          change.organizationId,
          '-',
          `${change.promotionCodeId}: ${change.note}`,
        ];
      case 'review':
        return ['review', 'manual', change.organizationId, '-', change.note];
    }
  });

  const widths = header.map((title, index) =>
    Math.min(
      index === 4 ? 200 : 40,
      Math.max(title.length, ...rows.map((row) => row[index].length)),
    ),
  );
  const line = (row: string[]) =>
    row
      .map((value, index) => value.padEnd(widths[index]))
      .join(' | ')
      .trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('-+-'), ...rows.map(line)].join('\n');
}
