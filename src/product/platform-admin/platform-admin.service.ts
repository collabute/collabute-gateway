import { Injectable } from '@nestjs/common';
import { count, desc, eq, gte, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { startupGrantApplications } from '@/database/schema';
import { organization, user } from '@/database/schema/auth';
import { organizationBilling } from '@/database/schema/billing';
import { fillWeeklySignups, summarizeMoney } from './platform-admin.summary';

const RECENT_PEOPLE = 8;
const RECENT_APPLICATIONS = 24;

@Injectable()
export class PlatformAdminService {
  constructor(private readonly drizzle: DrizzleService) {}

  async overview(now = new Date()) {
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const trendStart = new Date(now.getTime() - 56 * 24 * 60 * 60 * 1000);

    const [totalRow, weekRow, monthRow, recent, trendRows, billingRows, applications] =
      await Promise.all([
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
          .select({ name: user.name, email: user.email, createdAt: user.createdAt })
          .from(user)
          .orderBy(desc(user.createdAt))
          .limit(RECENT_PEOPLE),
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
            name: startupGrantApplications.name,
            email: startupGrantApplications.email,
            company: startupGrantApplications.company,
            site: startupGrantApplications.site,
            createdAt: startupGrantApplications.createdAt,
          })
          .from(startupGrantApplications)
          .orderBy(desc(startupGrantApplications.createdAt))
          .limit(RECENT_APPLICATIONS),
      ]);

    return {
      people: {
        total: Number(totalRow[0]?.value ?? 0),
        last7Days: Number(weekRow[0]?.value ?? 0),
        last30Days: Number(monthRow[0]?.value ?? 0),
        recent: recent.map((person) => ({
          name: person.name,
          email: person.email,
          createdAt: person.createdAt.toISOString(),
        })),
      },
      money: summarizeMoney(billingRows),
      trend: fillWeeklySignups(
        trendRows.map((row) => ({ week: row.week, count: Number(row.count) })),
        now,
      ),
      applications: applications.map((application) => ({
        name: application.name,
        email: application.email,
        company: application.company,
        site: application.site,
        createdAt: application.createdAt.toISOString(),
      })),
    };
  }
}
