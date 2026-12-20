import { BadRequestException } from '@nestjs/common';
import { gatewayLogRetentionCutoff } from '../logs/gateway-log-retention';

const dayMs = 86_400_000;
const istOffsetMs = 5.5 * 3_600_000;
const defaultLookbackDays = 30;
export const maxManualRangeDays = 31;

function lookbackDays() {
  const configured = Number(process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS);
  return Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : defaultLookbackDays;
}

export function explorerLookbackMs(now = new Date()) {
  return Math.max(Number(gatewayLogRetentionCutoff(now)), now.getTime() - lookbackDays() * dayMs);
}

function istDate(ms: number) {
  return new Date(ms + istOffsetMs).toISOString().slice(0, 10);
}

function parseIstMidnight(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const utc = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === value ? utc - istOffsetMs : null;
}

export function logExplorerRangeLimits(now = new Date()) {
  const floor = explorerLookbackMs(now);
  const firstFullDay = Math.ceil((floor + istOffsetMs) / dayMs) * dayMs - istOffsetMs;
  const earliestDate = istDate(firstFullDay);
  const latestDate = istDate(now.getTime());
  return { earliestDate, latestDate,
    maxDays: Math.min(maxManualRangeDays,
      Math.floor((Date.parse(latestDate + 'T00:00:00Z') - Date.parse(earliestDate + 'T00:00:00Z')) / dayMs) + 1) };
}

export function parseLogExplorerDateRange(input: unknown, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Choose a start and end date for the Log Explorer import.');
  }
  const { from, through } = input as Record<string, unknown>;
  const startMs = parseIstMidnight(from);
  const lastDayMs = parseIstMidnight(through);
  if (startMs === null || lastDayMs === null || startMs > lastDayMs) {
    throw new BadRequestException('Enter a valid IST date range with the start on or before the end.');
  }
  if ((lastDayMs - startMs) / dayMs + 1 > maxManualRangeDays) {
    throw new BadRequestException(`Select no more than ${maxManualRangeDays} days per import.`);
  }
  const endMs = Math.min(lastDayMs + dayMs, Math.floor(now.getTime() / 1000) * 1000);
  if (startMs < explorerLookbackMs(now) || endMs <= startMs || (through as string) > istDate(now.getTime())) {
    const limits = logExplorerRangeLimits(now);
    throw new BadRequestException(`Select complete IST days from ${limits.earliestDate} through ${limits.latestDate}. The Log Explorer lookback is ${lookbackDays()} days.`);
  }
  return { startMs: BigInt(startMs), endMs: BigInt(endMs) };
}
