import { BadGatewayException, BadRequestException } from '@nestjs/common';
import type { GatewayLogCategory } from '../shared/types';
import type { CloudflareResponse, CloudflareTrafficLog } from './cloudflare.types';
import { ExplorerError, nanosecondsPerMs, verifiedExplorerSlices, type LogExplorerClient } from './log-explorer';
import { mapExplorerRecords } from './log-explorer-records';

const hour = 3_600_000n * nanosecondsPerMs;
const dailySeconds = 86_400;
const maxCombinedRows = 200_000;
const internalFields = new Set(['id', 'eventTimeMs', 'sourceAccountId', 'logSource', 'importedAt', 'sourceDatetime']);

function proxyRange(query: string, now = Math.floor(Date.now() / 1000)) {
  if (typeof query !== 'string') throw new BadRequestException('Supply one query string.');
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if (!['from', 'to', 'page', 'limit'].includes(key) || params.getAll(key).length !== 1) {
      throw new BadRequestException('Use one value each for from, to, page, and limit.');
    }
  }
  const to = Number(params.get('to') ?? now);
  const from = Number(params.get('from') ?? to - dailySeconds);
  const page = Number(params.get('page') ?? 1);
  const limit = Number(params.get('limit') ?? 1000);
  if (![from, to, page, limit].every(Number.isSafeInteger) || from < 0 || to > now + 60 || to <= from ||
      to - from > dailySeconds || page < 1 || page > 200 || limit < 1 || limit > 5000) {
    throw new BadRequestException('Use Unix seconds and a valid window of up to 24 hours, page 1–200, and limit 1–5000.');
  }
  return { from: BigInt(from) * 1000n * nanosecondsPerMs, to: BigInt(to) * 1000n * nanosecondsPerMs, page, limit, endSeconds: to };
}

export async function readExplorerProxy<T>(
  client: LogExplorerClient, category: GatewayLogCategory, query = '', combined = false,
): Promise<CloudflareResponse<CloudflareTrafficLog<T>>> {
  const range = proxyRange(query);
  const logs: T[] = [];
  const skip = combined ? 0 : (range.page - 1) * range.limit;
  const limit = combined ? maxCombinedRows : range.limit;
  let scanned = 0;
  let requests = 0;
  const beforeQuery = () => {
    if (++requests > 1500) throw new ExplorerError('The query requires a narrower time range.', 'configuration');
  };
  try {
    const dataset = await client.dataset(category);
    for (let to = range.to; to > range.from;) {
      const from = to - hour > range.from ? to - hour : range.from;
      for await (const { interval, rows } of verifiedExplorerSlices(client, dataset, { from, to }, beforeQuery, 'descending')) {
        const mapped = mapExplorerRecords(dataset, client.accountId, interval, rows)
          .sort((a, b) => a.eventTimeMs === b.eventTimeMs ? a.id.localeCompare(b.id) : a.eventTimeMs > b.eventTimeMs ? -1 : 1);
        for (const eventRow of mapped) {
          if (scanned++ < skip) continue;
          if (logs.length === limit) throw new BadRequestException('The combined log read needs a narrower time range.');
          const event = Object.fromEntries(Object.entries(eventRow).filter(([key]) => !internalFields.has(key)).map(([key, value]) => [
            key, typeof value === 'string' && (key.endsWith('_ids') || key === 'resolved_ips') && value.startsWith('[')
              ? JSON.parse(value) : value,
          ]));
          logs.push({ ...event, datetime: Number(eventRow.eventTimeMs) / 1000 } as T);
          if (!combined && logs.length === limit) {
            return { success: true, errors: [], messages: [], result: { time: range.endSeconds, logs } };
          }
        }
      }
      to = from;
    }
    return { success: true, errors: [], messages: [], result: { time: range.endSeconds, logs } };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadGatewayException(error instanceof ExplorerError ? error.message : 'Could not read Cloudflare Log Explorer.', { cause: error });
  }
}
