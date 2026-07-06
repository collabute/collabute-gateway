import { eq } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { member } from '@/database/schema';

const ROLE_PRIORITY: Record<string, number> = { owner: 0, admin: 1, member: 2 };

interface MembershipRow {
  organizationId: string;
  role: string;
  createdAt: Date;
}

/**
 * Deterministically resolve a bare userId to one of their organization
 * memberships. Used by integration notification call sites that only have a
 * userId on hand (OAuth token tables carry no organizationId column).
 *
 * Preference order: higher-privilege role (owner > admin > member), then
 * oldest membership as a stable tiebreaker. This intentionally does not
 * consider billing/subscription status (unlike
 * `pickPreferredMembership` in session-enricher.service.ts) since this
 * helper only tags which org a notification belongs to, not which org's
 * feature set the user should see.
 */
export async function resolveUserOrganizationId(
  drizzle: DrizzleService,
  userId: string,
): Promise<string | null> {
  const rows: MembershipRow[] = await drizzle.db
    .select({
      organizationId: member.organizationId,
      role: member.role,
      createdAt: member.createdAt,
    })
    .from(member)
    .where(eq(member.userId, userId));

  if (rows.length === 0) {
    return null;
  }

  const [preferred] = [...rows].sort((a, b) => {
    const roleRank = (ROLE_PRIORITY[a.role] ?? 3) - (ROLE_PRIORITY[b.role] ?? 3);
    if (roleRank !== 0) return roleRank;
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  return preferred.organizationId;
}
