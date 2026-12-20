import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logExplorerRangeLimits, parseLogExplorerDateRange } from './log-explorer-range';

const now = new Date('2026-12-19T10:00:00.000Z');

test('inclusive IST dates become a bounded half-open Log Explorer interval', () => {
  const range = parseLogExplorerDateRange({ from: '2026-12-17', through: '2026-12-18' }, now);
  assert.deepEqual(range, {
    startMs: BigInt(Date.parse('2026-12-16T18:30:00.000Z')),
    endMs: BigInt(Date.parse('2026-12-18T18:30:00.000Z')),
  });
  assert.equal(parseLogExplorerDateRange({ from: '2026-12-19', through: '2026-12-19' }, now).endMs, BigInt(now.getTime()));
});

test('range validation rejects reversed, invalid, future, oversized and unavailable dates', () => {
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-12-20', through: '2026-12-20' }, now), /lookback/);
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-12-19', through: '2026-12-20' }, now), /lookback/);
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-12-18', through: '2026-12-17' }, now), /valid IST/);
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-12-00', through: '2026-12-18' }, now), /valid IST/);
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-10-01', through: '2026-12-18' }, now), /31 days/);
  assert.throws(() => parseLogExplorerDateRange({ from: '2026-11-19', through: '2026-11-19' }, now), /lookback/);
  assert.deepEqual(logExplorerRangeLimits(now), { earliestDate: '2026-11-20', latestDate: '2026-12-19', maxDays: 30 });
});

test('a configured upstream horizon admits a complete 31-day IST selection', t => {
  const previous = process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
  process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = '33';
  t.after(() => {
    if (previous === undefined) delete process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS;
    else process.env.GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS = previous;
  });
  assert.equal(logExplorerRangeLimits(now).maxDays, 31);
  const range = parseLogExplorerDateRange({ from: '2026-11-18', through: '2026-12-18' }, now);
  assert.equal(range.endMs - range.startMs, 31n * 86_400_000n);
});
