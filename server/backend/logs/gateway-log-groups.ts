import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Database from 'better-sqlite3';
import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { getDomain } from 'tldts';
import type { PrismaService } from '../prisma.service';
import type { GatewayLogCategory, GatewayLogFilters, GatewayLogGroupMode, GatewayLogGroupPage } from '../shared/types';
import { gatewayActionSql } from './gateway-log-actions';
import { gatewayLogFilterSql } from './gateway-log-filters';
import type { GatewayLogRange } from './gateway-log-range';
import { gatewayLogTableNames } from './gateway-log-retention';

const groupPageSize = 25;

export function logGroupMode(value: unknown): GatewayLogGroupMode {
  if (value === 'hostname' || value === 'domain') return value;
  throw new BadRequestException('Choose hostname or domain grouping.');
}

export function logGroupKey(value: unknown) {
  if (typeof value === 'string' && /^[a-z0-9._:-]{0,253}$/.test(value)) return value;
  throw new BadRequestException('Invalid Gateway log group.');
}

function normalizeTarget(value: string | null): string {
  const host = value?.trim().toLowerCase() ?? '';
  if (host === '.') return host;
  if (isIP(host) === 4) return host;
  if (/^[0-9a-f:.]+$/.test(host) && isIP(host) === 6) return new URL(`http://[${host}]/`).hostname.slice(1, -1);
  const ipv6 = /^\[([0-9a-f:.]+)\](?::\d+)?$/.exec(host);
  if (ipv6 && isIP(ipv6[1]) === 6) return new URL(`http://[${ipv6[1]}]/`).hostname.slice(1, -1);
  // Reject arbitrary authorities such as URLs or credentials before resolving the name.
  const domain = host.replace(/:\d+$/, '').replace(/\.+$/, '');
  if (!/^[\p{L}\p{N}\p{M}._-]{1,253}$/u.test(domain)) return '';
  const ascii = /^[a-z0-9._-]+$/.test(domain) ? domain : domainToASCII(domain);
  return /^[a-z0-9._-]{1,253}$/.test(ascii) ? ascii : '';
}

const targetColumns = {
  dns: Prisma.sql`"query"`,
  network: Prisma.sql`"sni"`,
  http: Prisma.sql`"http_host"`,
};

export function gatewayGroupSql(category: GatewayLogCategory, mode: GatewayLogGroupMode) {
  const target = Prisma.sql`gateway_group_key(${targetColumns[category]}, ${mode})`;
  return category === 'network'
    ? Prisma.sql`coalesce(nullif(${target}, ''), gateway_group_key("destination_ip", ${mode}))`
    : target;
}

export function queryGatewayGroups<T>(prisma: PrismaService, query: Prisma.Sql): T[] {
  // Register the query-local Public Suffix List function through better-sqlite3's supported API.
  const db = new Database(prisma.databasePath, { readonly: true, fileMustExist: true });
  const domains = new Map<string, string>();
  try {
    db.function('gateway_group_key', { deterministic: true }, (value: string | null, mode: GatewayLogGroupMode) => {
      const host = normalizeTarget(value);
      if (mode !== 'domain' || !host || isIP(host)) return host;
      const cached = domains.get(host);
      if (cached !== undefined) return cached;
      // Group hosted subdomains under the provider's registered domain.
      const domain = getDomain(host, { allowPrivateDomains: false }) ?? host;
      if (domains.size < 8192) domains.set(host, domain);
      return domain;
    });
    return db.prepare(query.sql).all(...query.values) as T[];
  } finally {
    db.close();
  }
}

function groupCursor(mode: GatewayLogGroupMode, cursor?: string) {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== 'string' || !/^[\w-]{1,400}$/.test(cursor)) throw new BadRequestException('Invalid Gateway group cursor.');
  try {
    const [savedMode, count, key]: unknown[] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (mode !== savedMode || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) throw new Error();
    return { count, key: logGroupKey(key) };
  } catch {
    throw new BadRequestException('Invalid Gateway group cursor.');
  }
}

export function readGatewayGroups(
  prisma: PrismaService, accountId: string, category: GatewayLogCategory, mode: GatewayLogGroupMode,
  range: GatewayLogRange, filters: GatewayLogFilters, cursor?: string,
): GatewayLogGroupPage {
  const table = Prisma.raw(`"${gatewayLogTableNames[category]}"`);
  const position = groupCursor(mode, cursor);
  const page = position ? Prisma.sql`WHERE "count" < ${position.count} OR ("count" = ${position.count} AND "key" > ${position.key})` : Prisma.empty;
  const rows = queryGatewayGroups<{ key: string; count: number; blockedCount: number; lastSeen: string }>(prisma, Prisma.sql`
    WITH grouped AS (
      SELECT ${gatewayGroupSql(category, mode)} AS "key", COUNT(*) AS "count",
        SUM(CASE WHEN ${gatewayActionSql(category)} = 'Block' THEN 1 ELSE 0 END) AS "blockedCount",
        CAST(MAX("eventTimeMs") AS TEXT) AS "lastSeen"
      FROM ${table}
      WHERE "sourceAccountId" = ${accountId} AND "eventTimeMs" >= ${BigInt(range.start)} AND "eventTimeMs" < ${BigInt(range.end)}
        ${gatewayLogFilterSql(category, filters)}
      GROUP BY "key"
    )
    SELECT * FROM grouped ${page} ORDER BY "count" DESC, "key" LIMIT ${groupPageSize + 1}
  `);
  const shown = rows.slice(0, groupPageSize);
  const last = shown.at(-1);
  return {
    groups: shown.map(({ key, count, blockedCount, lastSeen }) => ({
      key, count, blockedCount, latestAt: new Date(Number(lastSeen)).toISOString(),
    })),
    nextCursor: last && rows.length > groupPageSize
      ? Buffer.from(JSON.stringify([mode, last.count, last.key])).toString('base64url') : null,
  };
}
