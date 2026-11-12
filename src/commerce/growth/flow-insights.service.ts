import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { flowActivation, flowDailyStats, member, user } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import {
  addDays,
  buildInsights,
  computeWpm,
  isoWeekStart,
  rankLeaderboard,
  resolveLeaderboardOrg,
  toCount,
  todayIn,
  utcDate,
  WPM_MIN_WORDS,
  wpmPercentile,
  type FlowInsights,
  type LeaderboardEntry,
} from './flow-insights';

export type LeaderboardPeriod = 'week' | 'all';

export interface FlowLeaderboard {
  period: LeaderboardPeriod;
  /** Monday of the caller's local week for `week` (takes count by each user's local date from that day); null for `all`. */
  periodStart: string | null;
  members: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  hidden: boolean;
  reason?: 'no_org';
}

/** Everyone's 30-day speeds change slowly; one query per instance every 10 minutes. */
const SPEEDS_TTL_MS = 10 * 60 * 1000;
/** 372 days × apps × categories × platforms; far above real use. */
const INSIGHT_ROWS_LIMIT = 20_000;

/** Flow insights for one user and the leaderboard of their current organization. Counts only. */
@Injectable()
export class FlowInsightsService {
  /** The promise itself is cached, so an expiry under load runs one query, not one per request. */
  private speeds: { at: number; values: Promise<number[]> } | null = null;

  constructor(private readonly drizzle: DrizzleService) {}

  async getInsights(userId: string, now = new Date()): Promise<FlowInsights> {
    const db = this.drizzle.db;
    const [[profile], [activation], [totals], rows, speeds] = await Promise.all([
      db.select({ timezone: user.timezone }).from(user).where(eq(user.id, userId)).limit(1),
      db
        .select({ wordsTotal: flowActivation.wordsTotal })
        .from(flowActivation)
        .where(eq(flowActivation.userId, userId))
        .limit(1),
      db
        .select({
          words: sql<string>`coalesce(sum(${flowDailyStats.words}), 0)::bigint`,
          takes: sql<string>`coalesce(sum(${flowDailyStats.takes}), 0)::bigint`,
          fixes: sql<string>`coalesce(sum(${flowDailyStats.fixes}), 0)::bigint`,
        })
        .from(flowDailyStats)
        .where(eq(flowDailyStats.userId, userId)),
      db
        .select({
          localDate: flowDailyStats.localDate,
          app: flowDailyStats.app,
          category: flowDailyStats.category,
          platform: flowDailyStats.platform,
          words: flowDailyStats.words,
          durationMs: flowDailyStats.durationMs,
        })
        .from(flowDailyStats)
        .where(and(eq(flowDailyStats.userId, userId), gte(flowDailyStats.localDate, addDays(utcDate(now), -372))))
        // Newest first, so a pathological number of apps trims the oldest days.
        .orderBy(desc(flowDailyStats.localDate))
        .limit(INSIGHT_ROWS_LIMIT),
      this.recentSpeeds(now),
    ]);
    return buildInsights({
      rows,
      // The lifetime total predates per-day stats, so it can be larger than their sum.
      totals: {
        words: Math.max(activation?.wordsTotal ?? 0, toCount(totals?.words)),
        takes: toCount(totals?.takes),
        fixes: toCount(totals?.fixes),
      },
      today: todayIn(profile?.timezone, now),
      wpmPercentileOf: (wpm) => wpmPercentile(wpm, speeds),
    });
  }

  async getLeaderboard(
    caller: Pick<RequestUser, 'id' | 'activeOrganizationId' | 'membership'>,
    period: LeaderboardPeriod,
    now = new Date(),
  ): Promise<FlowLeaderboard> {
    const memberships = await this.drizzle.db
      .select({
        organizationId: member.organizationId,
        timezone: sql<string | null>`(select ${user.timezone} from ${user} where ${user.id} = ${caller.id})`,
      })
      .from(member)
      .where(eq(member.userId, caller.id));
    // The week follows the caller's calendar (UTC without a known zone). Each teammate's rows
    // keep their own stored local dates, so someone in another zone can be a day ahead or behind.
    const weekStart = isoWeekStart(todayIn(memberships[0]?.timezone, now));
    const periodStart = period === 'week' ? `${weekStart}T00:00:00.000Z` : null;
    const organizationId = resolveLeaderboardOrg(
      caller.activeOrganizationId,
      caller.membership?.organizationId,
      memberships.map((row) => row.organizationId),
    );
    if (!organizationId) {
      const hidden = await this.isHidden(caller.id);
      return { period, periodStart, members: [], me: null, hidden, reason: 'no_org' };
    }

    // Week: one correlated sum per member over the (user, date) primary key prefix.
    const words =
      period === 'week'
        ? sql<string>`coalesce((select sum(${flowDailyStats.words}) from ${flowDailyStats} where ${flowDailyStats.userId} = ${member.userId} and ${flowDailyStats.localDate} >= ${weekStart}), 0)::bigint`
        : sql<number>`coalesce(${flowActivation.wordsTotal}, 0)`;
    const rows = await this.drizzle.db
      .select({
        userId: member.userId,
        name: user.name,
        image: user.image,
        hidden: sql<boolean>`coalesce(${flowActivation.leaderboardHidden}, false)`,
        words,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .leftJoin(flowActivation, eq(flowActivation.userId, member.userId))
      .where(eq(member.organizationId, organizationId));

    const unique = [...new Map(rows.map((row) => [row.userId, { ...row, words: toCount(row.words) }])).values()];
    return { period, periodStart, ...rankLeaderboard(unique, caller.id) };
  }

  async getPreferences(userId: string): Promise<{ flowLeaderboardHidden: boolean }> {
    return { flowLeaderboardHidden: await this.isHidden(userId) };
  }

  async setPreferences(userId: string, hidden: boolean): Promise<{ flowLeaderboardHidden: boolean }> {
    await this.drizzle.db
      .insert(flowActivation)
      .values({ userId, leaderboardHidden: hidden })
      .onConflictDoUpdate({ target: flowActivation.userId, set: { leaderboardHidden: hidden, updatedAt: new Date() } });
    return { flowLeaderboardHidden: hidden };
  }

  private async isHidden(userId: string): Promise<boolean> {
    const [row] = await this.drizzle.db
      .select({ hidden: flowActivation.leaderboardHidden })
      .from(flowActivation)
      .where(eq(flowActivation.userId, userId))
      .limit(1);
    return Boolean(row?.hidden);
  }

  /** Every user's words per minute over the last 30 days (UTC dates), for the percentile. */
  private recentSpeeds(now: Date): Promise<number[]> {
    if (this.speeds && now.getTime() - this.speeds.at < SPEEDS_TTL_MS) return this.speeds.values;
    const entry = { at: now.getTime(), values: this.loadSpeeds(now) };
    this.speeds = entry;
    entry.values.catch(() => {
      if (this.speeds === entry) this.speeds = null;
    });
    return entry.values;
  }

  private async loadSpeeds(now: Date): Promise<number[]> {
    const rows = await this.drizzle.db
      .select({
        words: sql<string>`sum(${flowDailyStats.words})::bigint`,
        durationMs: sql<number>`sum(${flowDailyStats.durationMs})::float8`,
      })
      .from(flowDailyStats)
      .where(gte(flowDailyStats.localDate, addDays(utcDate(now), -29)))
      .groupBy(flowDailyStats.userId)
      .having(sql`sum(${flowDailyStats.words}) >= ${WPM_MIN_WORDS}`);
    return rows
      .map((row) => computeWpm(toCount(row.words), Number(row.durationMs)))
      .filter((wpm): wpm is number => wpm !== null);
  }
}
