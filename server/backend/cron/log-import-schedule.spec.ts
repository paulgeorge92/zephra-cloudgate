import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CLOUDFLARE_24HR_LOGS_CRON } from './cron.jobs';
import { nextLogImportAt } from './log-import-schedule';

test('the default 16:36 Kolkata schedule resolves to the same UTC instant on different hosts', () => {
  const originalZone = process.env.TZ;
  try {
    for (const zone of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      const next = nextLogImportAt(DEFAULT_CLOUDFLARE_24HR_LOGS_CRON, new Date('2026-12-06T11:05:59.500Z'));
      assert.equal(next?.toISOString(), '2026-12-06T11:06:00.000Z');
      const following = nextLogImportAt(DEFAULT_CLOUDFLARE_24HR_LOGS_CRON, next ?? undefined);
      assert.equal(following?.toISOString(), '2026-12-07T11:06:00.000Z');
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test('custom schedules use the Kolkata calendar for midnight, weekdays, ranges, and steps', () => {
  const sunday = new Date('2026-12-06T18:29:59.500Z');
  assert.equal(nextLogImportAt('0 0 * * 1', sunday)?.toISOString(), '2026-12-06T18:30:00.000Z');
  assert.equal(nextLogImportAt('5,15-45/15 0 * * 1', new Date('2026-12-06T18:35:00.000Z'))?.toISOString(),
    '2026-12-06T18:45:00.000Z');
  assert.equal(nextLogImportAt('0 0 29 2 0', new Date('2026-01-01T00:00:00.000Z'))?.toISOString(),
    '2032-02-28T18:30:00.000Z');
});

test('malformed and impossible schedules stop without an unbounded search', { timeout: 2_000 }, () => {
  const now = new Date('2026-12-06T00:00:00.000Z');
  for (const expression of ['', '* * * *', '60 * * * *', '*/0 * * * *', '4-2 * * * *', '1,,2 * * * *', '0 0 31 2 *']) {
    assert.equal(nextLogImportAt(expression, now), null, expression);
  }
});
