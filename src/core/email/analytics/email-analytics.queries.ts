import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, gte, lt, or, sql, type SQL } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  emailEvents,
  emailMessageBodies,
  emailMessages,
  notificationPreferences,
  users,
} from '@/database/schema';
import { EMAIL_HTML_RETENTION_DAYS } from './email-analytics.service';
import type { EmailStatus } from './ses-event';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 366;

export interface DateRange {
  from: Date;
  /** Exclusive. */
  to: Date;
}

export interface EmailCounts {
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  failed: number;
}

export interface EmailRates {
  deliveryRate: number;
  openRate: number;
  clickRate: number;
  bounceRate: number;
  complaintRate: number;
}

export interface EmailListFilters {
  range: DateRange;
  status?: EmailStatus;
  template?: string;
  /** Substring of a recipient address or the subject. */
  search?: string;
  /** Exact recipient address (to, cc or bcc). */
  recipient?: string;
}

const startOfUtcDay = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

function parseDay(value: string | undefined): Date | null {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : startOfUtcDay(date);
}

/**
 * Whole UTC days, `to` inclusive. Defaults to the last 30 days including
 * today and never spans more than a year.
 */
export function resolveRange(from: string | undefined, to: string | undefined, now = new Date()): DateRange {
  const end = new Date((parseDay(to) ?? startOfUtcDay(now)).getTime() + DAY_MS);
  let start = parseDay(from) ?? new Date(end.getTime() - DEFAULT_RANGE_DAYS * DAY_MS);
  if (start.getTime() >= end.getTime()) start = new Date(end.getTime() - DAY_MS);
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * DAY_MS) {
    start = new Date(end.getTime() - MAX_RANGE_DAYS * DAY_MS);
  }
  return { from: start, to: end };
}

const ratio = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);

/** Opens and clicks are measured against delivered mail; bounces and complaints against sent. */
export function withRates<T extends EmailCounts>(counts: T): T & EmailRates {
  return {
    ...counts,
    deliveryRate: ratio(counts.delivered, counts.sent),
    openRate: ratio(counts.opened, counts.delivered),
    clickRate: ratio(counts.clicked, counts.delivered),
    bounceRate: ratio(counts.bounced, counts.sent),
    complaintRate: ratio(counts.complained, counts.sent),
  };
}

const EMPTY_COUNTS: EmailCounts = {
  sent: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
  bounced: 0,
  complained: 0,
  failed: 0,
};

/** One entry per UTC day in the range, zero-filled where nothing was sent. */
export function fillDailySeries(
  range: DateRange,
  rows: Array<EmailCounts & { day: string }>,
): Array<EmailCounts & { date: string }> {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const series: Array<EmailCounts & { date: string }> = [];
  for (let at = range.from.getTime(); at < range.to.getTime(); at += DAY_MS) {
    const date = new Date(at).toISOString().slice(0, 10);
    const row = byDay.get(date);
    series.push({ date, ...EMPTY_COUNTS, ...(row ? countsOf(row) : {}) });
  }
  return series;
}

function countsOf(row: Partial<Record<keyof EmailCounts, unknown>>): EmailCounts {
  return {
    sent: Number(row.sent ?? 0),
    delivered: Number(row.delivered ?? 0),
    opened: Number(row.opened ?? 0),
    clicked: Number(row.clicked ?? 0),
    bounced: Number(row.bounced ?? 0),
    complained: Number(row.complained ?? 0),
    failed: Number(row.failed ?? 0),
  };
}

/** Escapes LIKE wildcards so a search for `50%_off` matches literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function rangeCondition(range: DateRange): SQL {
  return and(gte(emailMessages.sentAt, range.from), lt(emailMessages.sentAt, range.to))!;
}

export function emailListConditions(filters: EmailListFilters): SQL {
  const conditions: SQL[] = [rangeCondition(filters.range)];
  if (filters.status) conditions.push(eq(emailMessages.status, filters.status));
  if (filters.template) conditions.push(eq(emailMessages.template, filters.template));
  if (filters.recipient) {
    const address = filters.recipient.trim().toLowerCase();
    conditions.push(
      sql`${address} = ANY(${emailMessages.toAddresses} || ${emailMessages.ccAddresses} || ${emailMessages.bccAddresses})`,
    );
  }
  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${escapeLike(search.toLowerCase())}%`;
    conditions.push(
      or(
        sql`array_to_string(${emailMessages.toAddresses} || ${emailMessages.ccAddresses}, ' ') ILIKE ${pattern}`,
        sql`${emailMessages.subject} ILIKE ${pattern}`,
      )!,
    );
  }
  return and(...conditions)!;
}

/** Message counts by outcome, for select lists over email_messages. */
export const countColumns = {
  sent: sql<number>`count(*)::int`,
  delivered: sql<number>`(count(*) filter (where ${emailMessages.deliveredAt} is not null))::int`,
  opened: sql<number>`(count(*) filter (where ${emailMessages.firstOpenedAt} is not null))::int`,
  clicked: sql<number>`(count(*) filter (where ${emailMessages.firstClickedAt} is not null))::int`,
  bounced: sql<number>`(count(*) filter (where ${emailMessages.bouncedAt} is not null))::int`,
  complained: sql<number>`(count(*) filter (where ${emailMessages.complainedAt} is not null))::int`,
  failed: sql<number>`(count(*) filter (where ${emailMessages.status} in ('rejected', 'failed')))::int`,
};

const listColumns = {
  id: emailMessages.id,
  template: emailMessages.template,
  subject: emailMessages.subject,
  from: emailMessages.fromAddress,
  to: emailMessages.toAddresses,
  status: emailMessages.status,
  sentAt: emailMessages.sentAt,
  lastEventAt: emailMessages.lastEventAt,
  openCount: emailMessages.openCount,
  clickCount: emailMessages.clickCount,
};

@Injectable()
export class EmailAnalyticsQueries {
  constructor(private readonly drizzle: DrizzleService) {}

  async overview(range: DateRange) {
    const where = rangeCondition(range);
    const day = sql<string>`to_char(date_trunc('day', ${emailMessages.sentAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
    const [[totals], daily] = await Promise.all([
      this.drizzle.db.select(countColumns).from(emailMessages).where(where),
      this.drizzle.db
        .select({ day, ...countColumns })
        .from(emailMessages)
        .where(where)
        .groupBy(day),
    ]);
    return {
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      totals: withRates(countsOf(totals ?? {})),
      daily: fillDailySeries(range, daily),
    };
  }

  async list(filters: EmailListFilters, page: number, pageSize: number) {
    const where = emailListConditions(filters);
    const [rows, [total]] = await Promise.all([
      this.drizzle.db
        .select(listColumns)
        .from(emailMessages)
        .where(where)
        .orderBy(desc(emailMessages.sentAt), desc(emailMessages.id))
        .limit(pageSize)
        .offset(page * pageSize),
      this.drizzle.db.select({ value: count() }).from(emailMessages).where(where),
    ]);
    return {
      items: rows.map((row) => ({
        ...row,
        sentAt: row.sentAt.toISOString(),
        lastEventAt: row.lastEventAt?.toISOString() ?? null,
      })),
      total: Number(total?.value ?? 0),
      page,
      pageSize,
    };
  }

  async detail(id: string, now = new Date()) {
    const [message] = await this.drizzle.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, id))
      .limit(1);
    if (!message) return null;

    const [events, [body]] = await Promise.all([
      this.drizzle.db
        .select({
          id: emailEvents.id,
          type: emailEvents.type,
          occurredAt: emailEvents.occurredAt,
          recipients: emailEvents.recipients,
          link: emailEvents.link,
          ipAddress: emailEvents.ipAddress,
          userAgent: emailEvents.userAgent,
          details: emailEvents.details,
        })
        .from(emailEvents)
        .where(eq(emailEvents.messageId, id))
        .orderBy(asc(emailEvents.occurredAt)),
      this.drizzle.db
        .select({ html: emailMessageBodies.html, expiresAt: emailMessageBodies.expiresAt })
        .from(emailMessageBodies)
        .where(and(eq(emailMessageBodies.messageId, id), gt(emailMessageBodies.expiresAt, now)))
        .limit(1),
    ]);

    const iso = (value: Date | null) => value?.toISOString() ?? null;
    return {
      id: message.id,
      sesMessageId: message.sesMessageId,
      template: message.template,
      subject: message.subject,
      from: message.fromAddress,
      to: message.toAddresses,
      cc: message.ccAddresses,
      bcc: message.bccAddresses,
      userId: message.userId,
      organizationId: message.organizationId,
      tags: message.tags,
      status: message.status,
      sentAt: message.sentAt.toISOString(),
      lastEventAt: iso(message.lastEventAt),
      deliveredAt: iso(message.deliveredAt),
      firstOpenedAt: iso(message.firstOpenedAt),
      lastOpenedAt: iso(message.lastOpenedAt),
      openCount: message.openCount,
      firstClickedAt: iso(message.firstClickedAt),
      clickCount: message.clickCount,
      bouncedAt: iso(message.bouncedAt),
      bounceType: message.bounceType,
      complainedAt: iso(message.complainedAt),
      rejectedAt: iso(message.rejectedAt),
      events: events.map((event) => ({ ...event, occurredAt: event.occurredAt.toISOString() })),
      html: body?.html ?? null,
      htmlExpiresAt: new Date(message.sentAt.getTime() + EMAIL_HTML_RETENTION_DAYS * DAY_MS).toISOString(),
    };
  }

  async templates(range: DateRange) {
    const rows = await this.drizzle.db
      .select({
        template: emailMessages.template,
        ...countColumns,
        lastSentAt: sql<Date>`max(${emailMessages.sentAt})`.mapWith(emailMessages.sentAt),
      })
      .from(emailMessages)
      .where(rangeCondition(range))
      .groupBy(emailMessages.template)
      .orderBy(desc(sql`count(*)`), asc(emailMessages.template));
    return {
      items: rows.map((row) => ({
        template: row.template,
        ...withRates(countsOf(row)),
        lastSentAt: row.lastSentAt.toISOString(),
      })),
    };
  }

  async recipients(range: DateRange, search: string | undefined, page: number, pageSize: number) {
    const pattern = search?.trim() ? `%${escapeLike(search.trim().toLowerCase())}%` : null;
    const filter = pattern ? sql`and r.address ILIKE ${pattern}` : sql``;
    const source = sql`
      from ${emailMessages} m
      cross join lateral unnest(m.to_addresses || m.cc_addresses) as r(address)
      where m.sent_at >= ${range.from} and m.sent_at < ${range.to} ${filter}`;

    const [rows, totals] = await Promise.all([
      this.drizzle.db.execute<{
        address: string;
        sent: number;
        delivered: number;
        opened: number;
        clicked: number;
        bounced: number;
        complained: number;
        failed: number;
        last_activity_at: Date | string;
      }>(sql`
        select r.address,
          count(*)::int as sent,
          (count(*) filter (where m.delivered_at is not null))::int as delivered,
          (count(*) filter (where m.first_opened_at is not null))::int as opened,
          (count(*) filter (where m.first_clicked_at is not null))::int as clicked,
          (count(*) filter (where m.bounced_at is not null))::int as bounced,
          (count(*) filter (where m.complained_at is not null))::int as complained,
          (count(*) filter (where m.status in ('rejected', 'failed')))::int as failed,
          max(greatest(m.sent_at, coalesce(m.last_event_at, m.sent_at))) as last_activity_at
        ${source}
        group by r.address
        order by last_activity_at desc, r.address asc
        limit ${pageSize} offset ${page * pageSize}`),
      this.drizzle.db.execute<{ total: number }>(
        sql`select count(distinct r.address)::int as total ${source}`,
      ),
    ]);

    return {
      items: rows.rows.map((row) => ({
        address: row.address,
        ...withRates(countsOf(row)),
        lastActivityAt: new Date(row.last_activity_at).toISOString(),
      })),
      total: Number(totals.rows[0]?.total ?? 0),
      page,
      pageSize,
    };
  }

  /**
   * Addresses a bulk or campaign email must skip: users who turned product
   * emails (PRODUCT_TIPS) off, permanent bounces and complaints.
   */
  async exclusions() {
    const rows = await this.drizzle.db.execute<{ address: string; reason: ExclusionReason }>(sql`
      select lower(u.email) as address, 'product_tips_off' as reason
        from ${notificationPreferences} p
        join ${users} u on u.id = p.user_id
        where p.category = 'PRODUCT_TIPS' and p.delivery_mode = 'OFF'
      union
      select lower(r.address), 'hard_bounce'
        from ${emailEvents} e
        cross join lateral unnest(e.recipients) as r(address)
        where e.type = 'bounce' and e.details->>'bounceType' = 'Permanent'
      union
      select lower(r.address), 'complaint'
        from ${emailEvents} e
        cross join lateral unnest(e.recipients) as r(address)
        where e.type = 'complaint'`);

    const byReason: Record<ExclusionReason, string[]> = { product_tips_off: [], hard_bounce: [], complaint: [] };
    for (const row of rows.rows) byReason[row.reason].push(row.address);
    for (const list of Object.values(byReason)) list.sort();
    return {
      addresses: [...new Set(rows.rows.map((row) => row.address))].sort(),
      productTipsOff: byReason.product_tips_off,
      hardBounced: byReason.hard_bounce,
      complained: byReason.complaint,
    };
  }
}

type ExclusionReason = 'product_tips_off' | 'hard_bounce' | 'complaint';
