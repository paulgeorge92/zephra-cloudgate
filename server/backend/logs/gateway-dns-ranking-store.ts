import type { Prisma } from '@prisma/client';

export const dnsRankingHourMs = 3_600_000;
export const dnsRankingDayMs = 24 * dnsRankingHourMs;

export function dnsRankingEnabled() {
  return process.env.GATEWAY_DNS_RANKING_CACHE !== 'false';
}

export async function invalidateDnsRankingHours(
  tx: Prisma.TransactionClient, accountId: string, eventTimes: bigint[],
) {
  if (!eventTimes.length) return;
  const hour = BigInt(dnsRankingHourMs);
  const hours = new Set(eventTimes.map(time => time / hour * hour));
  const values = JSON.stringify(Array.from(hours, time => time.toString()));
  await tx.$executeRaw`
    INSERT INTO "GatewayDnsRankingHour" ("accountId", "hourMs", "counts")
    SELECT ${accountId}, CAST(value AS INTEGER), NULL FROM json_each(${values}) WHERE 1
    ON CONFLICT ("accountId", "hourMs") DO UPDATE SET "counts" = NULL
    WHERE "GatewayDnsRankingHour"."counts" IS NOT NULL
  `;
  await tx.$executeRaw`
    INSERT INTO "GatewayDnsRankingRefresh" ("accountId", "revision") VALUES (${accountId}, 1)
    ON CONFLICT ("accountId") DO UPDATE SET "revision" = "revision" + 1
  `;
}
