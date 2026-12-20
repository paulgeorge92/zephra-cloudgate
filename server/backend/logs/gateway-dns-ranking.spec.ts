import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../prisma.service';
import { readDnsPolicyRanking } from './gateway-dns-ranking';
import type { GatewayLogRange } from './gateway-log-range';

test('a busy DNS ranking transaction does not launch a raw range scan', async () => {
  let rawScans = 0;
  const prisma = {
    $transaction: async () => { throw Object.assign(new Error('Unable to start a transaction in the given time.'), { code: 'P2028' }); },
    $queryRaw: async () => { rawScans += 1; return []; },
  } as unknown as PrismaService;
  const range = { days: 30, start: Date.parse('2026-11-01T00:00:00Z'), end: Date.parse('2026-12-01T00:00:00Z') } as GatewayLogRange;
  await assert.rejects(readDnsPolicyRanking(prisma, 'a'.repeat(32), range), ServiceUnavailableException);
  assert.equal(rawScans, 0);
});
