import { createHash } from 'node:crypto';
import type { CloudflareResponse, CloudflareTrafficLog } from './cloudflare.types';

const pageSize = 5_000;
const maxPages = 200;

export class GatewayLogPageError extends Error {}

export async function* gatewayLogPages<T>(
  category: string,
  query: string,
  eventId: (log: T) => string,
  load: (params: URLSearchParams) => Promise<CloudflareResponse<CloudflareTrafficLog<T>>>,
  pageLimit = maxPages,
) {
  const params = new URLSearchParams(query);
  params.set('limit', String(pageSize));
  const seen = new Set<string>();
  for (let page = 1; page <= pageLimit + 1; page += 1) {
    params.set('page', String(page));
    const fail = (reason: string, cause?: unknown) => new GatewayLogPageError(`${category} logs, page ${page}. ${reason}`, { cause });
    let response: CloudflareResponse<CloudflareTrafficLog<T>>;
    try {
      response = await load(params);
    } catch (error) {
      throw fail('Cloudflare could not return this page.', error);
    }
    const logs = response.result?.logs;
    if (!response.success || !Array.isArray(logs)) throw fail('Cloudflare returned an incomplete log page.');
    if (!logs.length) return;
    if (page > pageLimit || logs.length > pageSize) throw fail('The import exceeded its pagination limit.');
    const ids = logs.map(log => log && eventId(log));
    if (ids.some(id => typeof id !== 'string' || !id.trim())) throw fail('A log entry is missing its Cloudflare event ID.');
    const fingerprint = createHash('sha256').update(JSON.stringify(ids.sort())).digest('hex');
    if (seen.has(fingerprint)) throw fail('Cloudflare repeated an earlier log page.');
    seen.add(fingerprint);
    yield logs;
  }
}

export async function collectGatewayLogs<T>(pages: AsyncIterable<T[]>) {
  const logs: T[] = [];
  for await (const page of pages) logs.push(...page);
  return logs;
}
