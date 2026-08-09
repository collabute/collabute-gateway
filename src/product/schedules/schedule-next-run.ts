import type { ScheduleSpec } from '@/database/schema/schedules';

/**
 * Compute the next run after `from` for a schedule spec.
 * Supports once (ISO), 5-field cron (min hour dom mon dow), and basic FREQ=DAILY|WEEKLY rrule.
 */
export function computeNextRunAt(
  spec: ScheduleSpec,
  timezone: string,
  from: Date = new Date(),
): Date | null {
  if (spec.type === 'once') {
    const runAt = new Date(spec.runAt);
    if (Number.isNaN(runAt.getTime())) return null;
    return runAt.getTime() > from.getTime() ? runAt : null;
  }

  if (spec.type === 'cron') {
    return nextCronOccurrence(spec.expression, timezone, from);
  }

  if (spec.type === 'rrule') {
    return nextRruleOccurrence(spec.rrule, timezone, from);
  }

  return null;
}

function nextCronOccurrence(expression: string, timezone: string, from: Date): Date | null {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;

  const [minutePart, hourPart, domPart, monthPart, dowPart] = parts;
  const cursor = new Date(from.getTime() + 60_000);
  cursor.setUTCSeconds(0, 0);

  // Scan up to 8 days of minutes — enough for weekly schedules.
  for (let i = 0; i < 60 * 24 * 8; i += 1) {
    const zoned = getZonedParts(cursor, timezone);
    if (
      matchesCronField(minutePart, zoned.minute, 0, 59) &&
      matchesCronField(hourPart, zoned.hour, 0, 23) &&
      matchesCronField(domPart, zoned.day, 1, 31) &&
      matchesCronField(monthPart, zoned.month, 1, 12) &&
      matchesCronField(dowPart, zoned.weekday, 0, 6)
    ) {
      return cursor;
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }

  return null;
}

function nextRruleOccurrence(rrule: string, timezone: string, from: Date): Date | null {
  const upper = rrule.toUpperCase();
  const freqMatch = /FREQ=(DAILY|WEEKLY)/.exec(upper);
  if (!freqMatch) return null;

  const byDayMatch = /BYDAY=([A-Z,]+)/.exec(upper);
  const byHourMatch = /BYHOUR=(\d+)/.exec(upper);
  const byMinuteMatch = /BYMINUTE=(\d+)/.exec(upper);
  const hour = byHourMatch ? Number.parseInt(byHourMatch[1], 10) : 9;
  const minute = byMinuteMatch ? Number.parseInt(byMinuteMatch[1], 10) : 0;

  const dayMap: Record<string, number> = {
    SU: 0,
    MO: 1,
    TU: 2,
    WE: 3,
    TH: 4,
    FR: 5,
    SA: 6,
  };
  const days = byDayMatch
    ? byDayMatch[1]
        .split(',')
        .map((d) => dayMap[d])
        .filter((d): d is number => d !== undefined)
    : null;

  const cursor = new Date(from.getTime() + 60_000);
  cursor.setUTCSeconds(0, 0);

  for (let i = 0; i < 60 * 24 * 14; i += 1) {
    const zoned = getZonedParts(cursor, timezone);
    const freqOk =
      freqMatch[1] === 'DAILY' ||
      (freqMatch[1] === 'WEEKLY' && (days === null || days.includes(zoned.weekday)));
    if (freqOk && zoned.hour === hour && zoned.minute === minute) {
      return cursor;
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }

  return null;
}

function matchesCronField(field: string, value: number, min: number, max: number): boolean {
  if (field === '*') return true;

  for (const part of field.split(',')) {
    if (part.includes('/')) {
      const [range, stepRaw] = part.split('/');
      const step = Number.parseInt(stepRaw, 10);
      if (!Number.isFinite(step) || step <= 0) continue;
      const start = range === '*' ? min : Number.parseInt(range, 10);
      if (!Number.isFinite(start)) continue;
      if (value >= start && (value - start) % step === 0) return true;
      continue;
    }

    if (part.includes('-')) {
      const [aRaw, bRaw] = part.split('-');
      const a = Number.parseInt(aRaw, 10);
      const b = Number.parseInt(bRaw, 10);
      if (Number.isFinite(a) && Number.isFinite(b) && value >= a && value <= b) return true;
      continue;
    }

    const n = Number.parseInt(part, 10);
    if (Number.isFinite(n) && n === value && n >= min && n <= max) return true;
  }

  return false;
}

function getZonedParts(
  date: Date,
  timezone: string,
): { minute: number; hour: number; day: number; month: number; weekday: number } {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(date).map((p) => [p.type, p.value]),
    ) as Record<string, string>;

    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };

    return {
      minute: Number.parseInt(parts.minute ?? '0', 10),
      hour: Number.parseInt(parts.hour ?? '0', 10),
      day: Number.parseInt(parts.day ?? '1', 10),
      month: Number.parseInt(parts.month ?? '1', 10),
      weekday: weekdayMap[parts.weekday ?? 'Sun'] ?? 0,
    };
  } catch {
    return {
      minute: date.getUTCMinutes(),
      hour: date.getUTCHours(),
      day: date.getUTCDate(),
      month: date.getUTCMonth() + 1,
      weekday: date.getUTCDay(),
    };
  }
}
