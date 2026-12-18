import { BadRequestException } from '@nestjs/common';
import { gatewayLogRangeDays, type GatewayLogRangeDays } from '../shared/types';
import { gatewayLogRetentionCutoff } from './gateway-log-retention';

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const indiaOffsetMs = 330 * 60_000;

export function gatewayLogRange(daysInput?: string, untilInput?: string, fromInput?: string) {
  const days = daysInput === undefined ? 30 : Number(daysInput);
  if ((daysInput !== undefined && (typeof daysInput !== 'string' || !/^\d+$/.test(daysInput))) ||
    !gatewayLogRangeDays.includes(days as GatewayLogRangeDays)) throw new BadRequestException('Invalid Gateway log date range.');
  const now = new Date();
  const until = untilInput === undefined ? now.getTime() : Number(untilInput);
  if ((untilInput !== undefined && (typeof untilInput !== 'string' || !/^\d{1,13}$/.test(untilInput))) ||
    until > now.getTime() + dayMs || until <= Number(gatewayLogRetentionCutoff(now))) {
    throw new BadRequestException('Invalid Gateway log end time.');
  }
  const end = Math.min(until, now.getTime());
  const explicitFrom = fromInput === undefined ? undefined : Number(fromInput);
  if(explicitFrom !== undefined && (typeof fromInput !== 'string' || !/^\d{1,13}$/.test(fromInput) || explicitFrom >= end || end-explicitFrom > 365*dayMs)) {
    throw new BadRequestException('Invalid Gateway log start time.');
  }
  const start = Math.max(explicitFrom ?? end - days * dayMs, Number(gatewayLogRetentionCutoff(now)));
  const step = days === 1 ? hourMs : days === 365 ? 7 * dayMs : dayMs;
  // The weekly grid starts on Monday at 00:00 IST.
  const offset = days === 365 ? indiaOffsetMs - 4 * dayMs : indiaOffsetMs;
  const floor = Math.floor((start + offset) / step) * step - offset;
  return { start, end, floor, step, days: days as GatewayLogRangeDays };
}

export type GatewayLogRange = ReturnType<typeof gatewayLogRange>;
