import { ForbiddenException, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte, ne, sql, type SQL } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { flowDailyStats, member, organization, user } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import { resolveLeaderboardOrg, todayIn } from './flow-insights';
import {
  buildTeamUsage,
  csvFilename,
  csvHeader,
  csvLine,
  CSV_ROW_LIMIT,
  CSV_TRUNCATED_MARKER,
  emptyTeamUsage,
  isOrgAdmin,
  teamUsageWindow,
  type CsvColumn,
  type CsvUsageRow,
  type TeamUsage,
  type TeamUsageRange,
  type TeamUsageRows,
} from './flow-team-usage';

type Caller = Pick<RequestUser, 'id' | 'activeOrganizationId' | 'membership'>;

export interface TeamUsageCsv {
  filename: string;
  truncated: boolean;
  /** CSV text in chunks of up to CSV_CHUNK_LINES lines. */
  chunks: Iterable<string>;
}

const CSV_CHUNK_LINES = 500;
const words = sql<string>`coalesce(sum(${flowDailyStats.words}), 0)::bigint`;
const takes = sql<string>`coalesce(sum(${flowDailyStats.takes}), 0)::bigint`;
const users = sql<string>`count(distinct ${flowDailyStats.userId})`;
const bucket = (unit: 'week' | 'month') =>
  sql<string>`to_char(date_trunc(${sql.raw(`'${unit}'`)}, ${flowDailyStats.localDate}::timestamp), 'YYYY-MM-DD')`;

/** Org-wide Flow usage for owners and admins. Counts, names and emails only; never logged. */
@Injectable()
export class FlowTeamUsageService {
  constructor(private readonly drizzle: DrizzleService) {}

  async getTeamUsage(caller: Caller, range: TeamUsageRange, app?: string, now = new Date()): Promise<TeamUsage> {
    const org = await this.adminOrg(caller);
    const window = teamUsageWindow(range, todayIn(org?.timezone, now));
    if (!org) return emptyTeamUsage(range, window);

    const db = this.drizzle.db;
    const current = this.filters(org.id, window.from, window.to, app);
    const week = bucket('week');
    const month = bucket('month');
    const [days, weeks, months, [totals], apps, members] = await Promise.all([
      db
        .select({
          date: flowDailyStats.localDate,
          words,
          mobileWords: sql<string>`coalesce(sum(${flowDailyStats.words}) filter (where ${flowDailyStats.platform} = 'mobile'), 0)::bigint`,
          users,
        })
        .from(flowDailyStats)
        .where(current)
        .groupBy(flowDailyStats.localDate),
      db.select({ weekStart: week, users }).from(flowDailyStats).where(current).groupBy(week),
      db.select({ month, users }).from(flowDailyStats).where(current).groupBy(month),
      this.totals(org.id, window, app),
      db
        .select({ app: flowDailyStats.app, words, distinct: sql<string>`count(*) over ()` })
        .from(flowDailyStats)
        .where(and(current, ne(flowDailyStats.app, '')))
        .groupBy(flowDailyStats.app)
        .orderBy(sql`sum(${flowDailyStats.words}) desc`, asc(flowDailyStats.app))
        .limit(10),
      this.members(org.id, current),
    ]);
    return buildTeamUsage(range, window, { days, weeks, months, totals, apps, members } as TeamUsageRows);
  }

  async exportCsv(
    caller: Caller,
    range: TeamUsageRange,
    columns: readonly CsvColumn[],
    app?: string,
    now = new Date(),
  ): Promise<TeamUsageCsv> {
    const org = await this.adminOrg(caller);
    if (!org) throw new ForbiddenException({ code: 'FLOW_NO_ORG', message: 'Join an organization first.' });

    const window = teamUsageWindow(range, todayIn(org.timezone, now));
    const byUser = columns.includes('user') || columns.includes('email');
    const byApp = columns.includes('app');
    const fields: Record<string, SQL | typeof flowDailyStats.localDate> = { date: flowDailyStats.localDate, words, takes };
    const groups: (SQL | typeof flowDailyStats.localDate)[] = [flowDailyStats.localDate];
    const order = [asc(flowDailyStats.localDate), sql`sum(${flowDailyStats.words}) desc`];
    if (byUser) {
      Object.assign(fields, { name: sql`${user.name}`, email: sql`${user.email}` });
      groups.push(sql`${flowDailyStats.userId}`, sql`${user.id}`);
      order.push(asc(user.email));
    }
    if (byApp) {
      fields.app = sql`${flowDailyStats.app}`;
      groups.push(sql`${flowDailyStats.app}`);
      order.push(asc(flowDailyStats.app));
    }
    // `user` only when a user column is asked for; left, so no stats row is ever dropped.
    let query = this.drizzle.db.select(fields).from(flowDailyStats).$dynamic();
    if (byUser) query = query.leftJoin(user, eq(user.id, flowDailyStats.userId));
    const rows = (await query
      .where(this.filters(org.id, window.from, window.to, app))
      .groupBy(...groups)
      .orderBy(...order)
      .limit(CSV_ROW_LIMIT + 1)) as unknown as CsvUsageRow[];

    const truncated = rows.length > CSV_ROW_LIMIT;
    const from = window.from ?? rows[0]?.date ?? window.to;
    return {
      filename: csvFilename(org.slug, from, window.to),
      truncated,
      chunks: csvChunks(rows.slice(0, CSV_ROW_LIMIT), columns, truncated),
    };
  }

  /**
   * The caller's org (as on the leaderboard) when they own or administer it; 403 otherwise.
   * Comes with the caller's timezone: the window ends on the caller's local today (UTC without a
   * known zone), while each member's rows keep their own stored local dates.
   */
  private async adminOrg(caller: Caller): Promise<{ id: string; slug: string; timezone: string | null } | null> {
    const memberships = await this.drizzle.db
      .select({
        organizationId: member.organizationId,
        role: member.role,
        slug: organization.slug,
        timezone: sql<string | null>`(select ${user.timezone} from ${user} where ${user.id} = ${caller.id})`,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, caller.id));
    const id = resolveLeaderboardOrg(
      caller.activeOrganizationId,
      caller.membership?.organizationId,
      memberships.map((row) => row.organizationId),
    );
    if (!id) return null;
    const rows = memberships.filter((row) => row.organizationId === id);
    if (!isOrgAdmin(rows.map((row) => row.role))) {
      throw new ForbiddenException({ code: 'FLOW_TEAM_USAGE_FORBIDDEN', message: 'Admin or owner role required' });
    }
    return { id, slug: rows[0].slug, timezone: rows[0].timezone ?? null };
  }

  /** Org members' rows in [from, to]; `user_id in (...)` keeps to the (user, date) primary key prefix. */
  private filters(organizationId: string, from: string | null, to: string, app?: string) {
    return and(
      sql`${flowDailyStats.userId} in (select ${member.userId} from ${member} where ${member.organizationId} = ${organizationId})`,
      from ? gte(flowDailyStats.localDate, from) : undefined,
      lte(flowDailyStats.localDate, to),
      app ? eq(flowDailyStats.app, app) : undefined,
    );
  }

  /** Current and previous period in one pass over both windows. */
  private totals(organizationId: string, window: ReturnType<typeof teamUsageWindow>, app?: string) {
    const from = window.from;
    const inCurrent = from ? sql`${flowDailyStats.localDate} >= ${from}` : sql`true`;
    return this.drizzle.db
      .select({
        words: sql<string>`coalesce(sum(${flowDailyStats.words}) filter (where ${inCurrent}), 0)::bigint`,
        takes: sql<string>`coalesce(sum(${flowDailyStats.takes}) filter (where ${inCurrent}), 0)::bigint`,
        users: sql<string>`count(distinct ${flowDailyStats.userId}) filter (where ${inCurrent})`,
        prevWords: sql<string>`coalesce(sum(${flowDailyStats.words}) filter (where not (${inCurrent})), 0)::bigint`,
        prevUsers: sql<string>`count(distinct ${flowDailyStats.userId}) filter (where not (${inCurrent}))`,
      })
      .from(flowDailyStats)
      .where(this.filters(organizationId, window.previous?.from ?? from, window.to, app));
  }

  /** Every member with their words and takes in the window, and their last day with Flow at all. */
  private members(organizationId: string, current: SQL | undefined) {
    const db = this.drizzle.db;
    const usage = db
      .select({ userId: flowDailyStats.userId, words: words.as('words'), takes: takes.as('takes') })
      .from(flowDailyStats)
      .where(current)
      .groupBy(flowDailyStats.userId)
      .as('usage');
    return db
      .select({
        userId: member.userId,
        name: user.name,
        email: user.email,
        image: user.image,
        role: member.role,
        words: sql<string>`coalesce(${usage.words}, 0)`,
        takes: sql<string>`coalesce(${usage.takes}, 0)`,
        lastActive: sql<
          string | null
        >`(select max(${flowDailyStats.localDate}) from ${flowDailyStats} where ${flowDailyStats.userId} = ${member.userId})::text`,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .leftJoin(usage, eq(usage.userId, member.userId))
      .where(eq(member.organizationId, organizationId));
  }
}

function* csvChunks(rows: readonly CsvUsageRow[], columns: readonly CsvColumn[], truncated: boolean) {
  let lines = [csvHeader(columns)];
  for (const row of rows) {
    lines.push(csvLine(row, columns));
    if (lines.length >= CSV_CHUNK_LINES) {
      yield `${lines.join('\r\n')}\r\n`;
      lines = [];
    }
  }
  if (truncated) lines.push(CSV_TRUNCATED_MARKER);
  if (lines.length) yield `${lines.join('\r\n')}\r\n`;
}
