import { DeputyMcpError } from './errors.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 62;
const DEFAULT_RANGE_DAYS = 14;

/**
 * Formats a Unix timestamp (seconds) into ISO 8601 in the given IANA timezone.
 */
export function formatIsoInTimezone(unixSeconds: number, timezone: string): string {
  const date = new Date(unixSeconds * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'longOffset',
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';

  const hour = get('hour') === '24' ? '00' : get('hour');
  const tzName = get('timeZoneName'); // e.g. "GMT+11:00" or "GMT"
  let offset = 'Z';
  if (tzName.startsWith('GMT') && tzName.length > 3) {
    offset = tzName.slice(3);
  }

  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}${offset}`;
}

export interface FormattedShiftTimes {
  startIso: string;
  endIso: string;
  human: string;
  durationHours: number;
  breakMinutes: number;
}

/**
 * Formats shift start/end Unix timestamps into ISO 8601 + a human-readable summary
 * like "Tue 9 Dec 09:00–17:30, 8.0h, 30m break" in the location's timezone.
 */
export function formatShiftTimes(
  startUnix: number,
  endUnix: number,
  timezone: string,
  breakMinutes = 0,
): FormattedShiftTimes {
  const startDate = new Date(startUnix * 1000);
  const endDate = new Date(endUnix * 1000);

  const dayFmt = new Intl.DateTimeFormat('en-AU', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const timeFmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  // Format parts for weekday, day, month cleanly without commas: "Tue 9 Dec"
  const dayParts = dayFmt.formatToParts(startDate);
  const weekday = dayParts.find((p) => p.type === 'weekday')?.value ?? '';
  const day = dayParts.find((p) => p.type === 'day')?.value ?? '';
  const month = dayParts.find((p) => p.type === 'month')?.value ?? '';

  const startTime = timeFmt.format(startDate);
  const endTime = timeFmt.format(endDate);

  const totalMinutes = Math.max(0, Math.round((endUnix - startUnix) / 60) - breakMinutes);
  const durationHours = Math.round((totalMinutes / 60) * 10) / 10;

  const breakPart = breakMinutes > 0 ? `, ${breakMinutes}m break` : '';
  const human = `${weekday} ${day} ${month} ${startTime}–${endTime}, ${durationHours.toFixed(1)}h${breakPart}`;

  return {
    startIso: formatIsoInTimezone(startUnix, timezone),
    endIso: formatIsoInTimezone(endUnix, timezone),
    human,
    durationHours,
    breakMinutes,
  };
}

/**
 * Parses Deputy's Mealbreak field (e.g. "00:30:00", "30", or numeric minutes) into minutes.
 */
export function parseMealbreakMinutes(mealbreak: unknown): number {
  if (typeof mealbreak === 'number' && Number.isFinite(mealbreak)) {
    return Math.max(0, Math.round(mealbreak));
  }
  if (typeof mealbreak === 'string') {
    const trimmed = mealbreak.trim();
    if (!trimmed) return 0;
    const hms = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
    if (hms) {
      const hours = Number(hms[1]);
      const mins = Number(hms[2]);
      return hours * 60 + mins;
    }
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) {
      return Math.max(0, Math.round(asNum));
    }
  }
  return 0;
}

/**
 * Returns today's YYYY-MM-DD in the given timezone.
 */
export function todayInTimezone(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Adds days to a YYYY-MM-DD date string.
 */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Validates and resolves a date range (default: today to +14 days, max 62 days).
 */
export function resolveDateRange(
  from?: string,
  to?: string,
  timezone = 'UTC',
  now = new Date(),
): { from: string; to: string } {
  const start = from ?? todayInTimezone(timezone, now);
  const end = to ?? addDays(start, DEFAULT_RANGE_DAYS);

  if (!DATE_RE.test(start)) {
    throw new DeputyMcpError(`Invalid "from" date "${start}"; expected YYYY-MM-DD`, 'INVALID_DATE');
  }
  if (!DATE_RE.test(end)) {
    throw new DeputyMcpError(`Invalid "to" date "${end}"; expected YYYY-MM-DD`, 'INVALID_DATE');
  }

  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    throw new DeputyMcpError('Invalid date range', 'INVALID_DATE');
  }
  if (endMs < startMs) {
    throw new DeputyMcpError(`"to" date (${end}) must be on or after "from" date (${start})`, 'INVALID_DATE');
  }
  const diffDays = Math.round((endMs - startMs) / (24 * 60 * 60 * 1000));
  if (diffDays > MAX_RANGE_DAYS) {
    throw new DeputyMcpError(
      `Date range of ${diffDays} days exceeds maximum of ${MAX_RANGE_DAYS} days`,
      'INVALID_DATE',
    );
  }

  return { from: start, to: end };
}
