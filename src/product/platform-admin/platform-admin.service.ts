import { Injectable, Logger } from '@nestjs/common';
import { count, desc, eq, gte, sql } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import { member, organization, session, user } from '@/database/schema/auth';
import { organizationBilling } from '@/database/schema/billing';
import { fillWeeklySignups, summarizeMoney } from './platform-admin.summary';

const PEOPLE_LIMIT = 500;
const ACTIVITY_LIMIT = 40;
const APPLICATION_LIMIT = 200;

interface WorkOsUserPage {
  data?: unknown[];
  list_metadata?: { after?: string | null };
}

@Injectable()
export class PlatformAdminService {
  private readonly logger = new Logger(PlatformAdminService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
  ) {}

  async overview(now = new Date()) {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const trendStart = new Date(now.getTime() - 56 * 24 * 60 * 60 * 1000);

    const [
      totalRow,
      weekRow,
      monthRow,
      peopleRows,
      memberships,
      trendRows,
      billingRows,
      applications,
      activity,
      workosTotal,
    ] = await Promise.all([
      this.drizzle.db.select({ value: count() }).from(user),
      this.drizzle.db
        .select({ value: count() })
        .from(user)
        .where(gte(user.createdAt, sevenDaysAgo)),
      this.drizzle.db
        .select({ value: count() })
        .from(user)
        .where(gte(user.createdAt, thirtyDaysAgo)),
      this.drizzle.db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
        })
        .from(user)
        .orderBy(desc(user.createdAt))
        .limit(PEOPLE_LIMIT),
      this.drizzle.db
        .select({
          userId: member.userId,
          role: member.role,
          workspace: organization.name,
        })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId)),
      this.drizzle.db
        .select({
          week: sql<string>`to_char(date_trunc('week', ${user.createdAt}), 'YYYY-MM-DD')`,
          count: sql<number>`count(*)::int`,
        })
        .from(user)
        .where(gte(user.createdAt, trendStart))
        .groupBy(sql`date_trunc('week', ${user.createdAt})`),
      this.drizzle.db
        .select({
          organizationId: organizationBilling.organizationId,
          organizationName: organization.name,
          tier: organizationBilling.currentTier,
          interval: organizationBilling.billingInterval,
          seats: organizationBilling.seatQuantity,
          status: organizationBilling.status,
        })
        .from(organizationBilling)
        .innerJoin(organization, eq(organization.id, organizationBilling.organizationId)),
      this.drizzle.db
        .select({
          id: startupGrantApplications.id,
          name: startupGrantApplications.name,
          email: startupGrantApplications.email,
          company: startupGrantApplications.company,
          site: startupGrantApplications.site,
          role: startupGrantApplications.role,
          teamSize: startupGrantApplications.teamSize,
          stage: startupGrantApplications.stage,
          backer: startupGrantApplications.backer,
          useCase: startupGrantApplications.useCase,
          source: startupGrantApplications.source,
          status: startupGrantApplications.status,
          decidedAt: startupGrantApplications.decidedAt,
          createdAt: startupGrantApplications.createdAt,
        })
        .from(startupGrantApplications)
        .orderBy(desc(startupGrantApplications.createdAt))
        .limit(APPLICATION_LIMIT),
      this.drizzle.db
        .select({
          id: session.id,
          name: user.name,
          email: user.email,
          createdAt: session.createdAt,
          ipAddress: session.ipAddress,
          userAgent: session.userAgent,
        })
        .from(session)
        .innerJoin(user, eq(user.id, session.userId))
        .orderBy(desc(session.createdAt))
        .limit(ACTIVITY_LIMIT),
      this.countWorkOsUsers(),
    ]);

    const membershipByUser = new Map<string, { workspace: string; role: string }>();
    for (const membership of memberships) {
      if (!membershipByUser.has(membership.userId)) {
        membershipByUser.set(membership.userId, {
          workspace: membership.workspace,
          role: membership.role,
        });
      }
    }

    const records = peopleRows.map((person) => {
      const membership = membershipByUser.get(person.id);
      return {
        id: person.id,
        name: person.name,
        email: person.email,
        createdAt: person.createdAt.toISOString(),
        workspace: membership?.workspace ?? null,
        role: membership?.role ?? null,
      };
    });

    return {
      people: {
        total: Number(totalRow[0]?.value ?? 0),
        last7Days: Number(weekRow[0]?.value ?? 0),
        last30Days: Number(monthRow[0]?.value ?? 0),
        workosTotal,
        recent: records.slice(0, 8).map(({ name, email, createdAt }) => ({
          name,
          email,
          createdAt,
        })),
        records,
      },
      money: summarizeMoney(billingRows),
      trend: fillWeeklySignups(
        trendRows.map((row) => ({ week: row.week, count: Number(row.count) })),
        now,
      ),
      applications: applications.map((application) => ({
        id: application.id,
        name: application.name,
        email: application.email,
        company: application.company,
        site: application.site,
        status: application.status === 'approved' || application.status === 'rejected'
          ? application.status
          : 'pending',
        decidedAt: application.decidedAt?.toISOString() ?? null,
        createdAt: application.createdAt.toISOString(),
      })),
      activity: activity.map((entry) => ({
        id: entry.id,
        name: entry.name,
        email: entry.email,
        createdAt: entry.createdAt.toISOString(),
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent ? entry.userAgent.slice(0, 120) : null,
      })),
    };
  }

  private async countWorkOsUsers(): Promise<number | null> {
    const apiKey = this.configService.get('WORKOS_API_KEY')?.trim();
    if (!apiKey) return null;

    try {
      let total = 0;
      let after: string | undefined;

      for (let page = 0; page < 10; page += 1) {
        const url = new URL('https://api.workos.com/user_management/users');
        url.searchParams.set('limit', '100');
        if (after) url.searchParams.set('after', after);

        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!response.ok) return null;

        const body = (await response.json()) as WorkOsUserPage;
        total += body.data?.length ?? 0;
        const next = body.list_metadata?.after ?? undefined;
        if (!next) return total;
        after = next;
      }

      return total;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown WorkOS error';
      this.logger.warn(`WorkOS user count failed: ${message}`);
      return null;
    }
  }
}
