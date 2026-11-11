import { Injectable } from '@nestjs/common';
import { and, eq, gte, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { flowActivation, flowDailyStats, member, user } from '@/database/schema';
import type { RequestUser } from '@/identity/session/types';
import {
  addDays,
  buildInsights,
  computeWpm,
  currentWeekStartUtc,
  rankLeaderboard,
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
  /** Monday 00:00 UTC for `week` (takes count by the user's local date from that day); null for `all`. */
  periodStart: string | null;
  members: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  hidden: boolean;
  reason?: 'no_org';
}

/** Everyone's 30-day speeds change slowly; one query per instance every 10 minutes. */
const SPEEDS_TTL_MS = 10 * 60 * 1000;

/** Flow insights for one user and the leaderboard of their current organization. Counts only. */
@Injectable()
export class FlowInsightsService {
  private speeds: { at: number; values: number[] } | null = null;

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
          words: sql<number>`coalesce(sum(${flowDailyStats.words}), 0)::int`,
          takes: sql<number>`coalesce(sum(${flowDailyStats.takes}), 0)::int`,
          fixes: sql<number>`coalesce(sum(${flowDailyStats.fixes}), 0)::int`,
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
          fixes: flowDailyStats.fixes,
          takes: flowDailyStats.takes,
        })
        .from(flowDailyStats)
        .where(and(eq(flowDailyStats.userId, userId), gte(flowDailyStats.localDate, addDays(utcDate(now), -372)))),
      this.recentSpeeds(now),
    ]);
    return buildInsights({
      rows,
      // The lifetime total predates per-day stats, so it can be larger than their sum.
      totals: {
        words: Math.max(activation?.wordsTotal ?? 0, Number(totals?.words ?? 0)),
        takes: Number(totals?.takes ?? 0),
        fixes: Number(totals?.fixes ?? 0),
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
    const weekStart = currentWeekStartUtc(now);
    const periodStart = period === 'week' ? `${weekStart}T00:00:00.000Z` : null;
    const organizationId = caller.activeOrganizationId ?? caller.membership?.organizationId ?? null;
    if (!organizationId) {
      const hidden = await this.isHidden(caller.id);
      return { period, periodStart, members: [], me: null, hidden, reason: 'no_org' };
    }

    // Week: one correlated sum per member over the (user, date) primary key prefix.
    const words =
      period === 'week'
        ? sql<number>`coalesce((select sum(${flowDailyStats.words}) from ${flowDailyStats} where ${flowDailyStats.userId} = ${member.userId} and ${flowDailyStats.localDate} >= ${weekStart}), 0)::int`
        : sql<number>`coalesce(${flowActivation.wordsTotal}, 0)::int`;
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

    const unique = [...new Map(rows.map((row) => [row.userId, { ...row, words: Number(row.words) }])).values()];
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
  private async recentSpeeds(now: Date): Promise<number[]> {
    if (this.speeds && now.getTime() - this.speeds.at < SPEEDS_TTL_MS) return this.speeds.values;
    const rows = await this.drizzle.db
      .select({
        words: sql<number>`sum(${flowDailyStats.words})::int`,
        durationMs: sql<number>`sum(${flowDailyStats.durationMs})::float8`,
      })
      .from(flowDailyStats)
      .where(gte(flowDailyStats.localDate, addDays(utcDate(now), -29)))
      .groupBy(flowDailyStats.userId)
      .having(sql`sum(${flowDailyStats.words}) >= ${WPM_MIN_WORDS}`);
    const values = rows
      .map((row) => computeWpm(Number(row.words), Number(row.durationMs)))
      .filter((wpm): wpm is number => wpm !== null);
    this.speeds = { at: now.getTime(), values };
    return values;
  }
}
