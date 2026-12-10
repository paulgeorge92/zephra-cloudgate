import { gatewayLogTimeZone } from '../shared/types';

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const daysInCalendarCycle = 146_097;
const indiaCalendar = new Intl.DateTimeFormat('en-IN', {
  timeZone: gatewayLogTimeZone, year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
});

export function nextLogImportAt(expression: string, now = new Date()) {
  return findLogImportAt(expression, now, 1);
}

export function latestLogImportAt(expression: string, now = new Date()) {
  return findLogImportAt(expression, now, -1);
}

function findLogImportAt(expression: string, now: Date, direction: 1 | -1) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 || !Number.isFinite(now.getTime())) return null;
  const minutes = parseField(fields[0], 0, 59);
  const hours = parseField(fields[1], 0, 23);
  const days = parseField(fields[2], 1, 31);
  const months = parseField(fields[3], 1, 12);
  const weekdays = parseField(fields[4], 0, 6);
  if (!minutes || !hours || !days || !months || !weekdays) return null;

  const times = [...hours].flatMap(hour => [...minutes].map(minute => hour * 60 + minute));
  const boundary = indianWallTime(now.getTime()) + (direction === 1 ? minuteMs : 0);
  const startOfDay = Math.floor(boundary / dayMs) * dayMs;
  // Gregorian dates and weekdays repeat every 400 years, including leap-day schedules.
  for (let offset = 0; offset <= daysInCalendarCycle; offset += 1) {
    const day = startOfDay + direction * offset * dayMs;
    const calendarDate = new Date(day);
    if (!months.has(calendarDate.getUTCMonth() + 1) || !days.has(calendarDate.getUTCDate()) ||
        !weekdays.has(calendarDate.getUTCDay())) continue;
    const minute = direction === 1
      ? times.find(time => day + time * minuteMs >= boundary)
      : times.findLast(time => day + time * minuteMs <= boundary);
    if (minute === undefined) continue;
    const wallTime = day + minute * minuteMs;
    const indiaOffset = indianWallTime(wallTime) - wallTime;
    return new Date(wallTime - indiaOffset);
  }
  return null;
}

function parseField(field: string, min: number, max: number) {
  const choices = new Set<number>();
  for (const part of field.split(',')) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const [, range, interval] = match;
    const step = interval === undefined ? 1 : Number(interval);
    const wildcard = range === '*';
    const [start, end = start] = wildcard ? [min, max] : range.split('-').map(Number);
    if (start < min || end > max || start > end || !Number.isSafeInteger(step) || step < 1 ||
        (interval !== undefined && !wildcard && !range.includes('-'))) return null;
    // Keep the existing numeric cron semantics for wildcard and range steps.
    const anchor = wildcard ? 0 : start;
    for (let value = start; value <= end; value += 1) {
      if ((value - anchor) % step === 0) choices.add(value);
    }
  }
  return choices.size ? new Set([...choices].sort((a, b) => a - b)) : null;
}

function indianWallTime(timestamp: number) {
  // Treat the Kolkata clock's calendar fields as UTC for calendar arithmetic only.
  const fields = Object.fromEntries(indiaCalendar.formatToParts(timestamp).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute);
}
