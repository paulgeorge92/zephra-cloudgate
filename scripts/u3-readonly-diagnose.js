/* Gate U3 diagnostic. Opens SQLite read-only and never changes data. */
/* eslint-disable @typescript-eslint/no-require-imports -- standalone diagnostic */
const Database = require('better-sqlite3');
const path = require('node:path');
const file = process.argv[2];
if (!file) throw new Error('Usage: node scripts/u3-readonly-diagnose.js <sqlite-file>');
const db = new Database(path.resolve(file), { readonly: true, fileMustExist: true });
db.defaultSafeIntegers(true);
const scalar = (sql, params = []) => db.prepare(sql).get(...params);
const rows = (sql, params = []) => db.prepare(sql).all(...params);
const result = {
  quickCheck: db.pragma('quick_check', { simple: true }),
  rawCounts: {},
  rawDateRanges: {},
  partitionStatus: rows('SELECT reportDate,status,sourceRevision,publishedRevision,definitionVersion,publishedAt,lastError FROM AnalyticsPartition ORDER BY reportDate'),
  analyticsRows: {},
  explorerWindows: rows('SELECT category,kind,status,startMs,endMs,availableFromMs,slices,fetched,inserted,finishedAt,lastError FROM GatewayLogExplorerWindow ORDER BY category,endMs'),
  analyticsState: rows('SELECT accountId,backfillInitializedAt,pausedAt,leaseUntilMs,mappingHash FROM AnalyticsState'),
  recentRuns: rows('SELECT id,trigger,status,reportDate,startedAt,finishedAt,coreRows,dimensionRows,error FROM AnalyticsRun ORDER BY startedAt DESC LIMIT 20'),
};
for (const [name, table, time] of [['dns', 'CloudflareDNSLog', 'eventTimeMs'], ['network', 'CloudflareNetworkLog', 'eventTimeMs'], ['http', 'CloudflareHTTPLog', 'eventTimeMs'], ['sessions', 'CloudflareNetworkSession', 'eventTimeMs']]) {
  result.rawCounts[name] = scalar(`SELECT COUNT(*) n FROM ${table}`).n.toString();
  result.rawDateRanges[name] = scalar(`SELECT MIN(${time}) firstMs,MAX(${time}) lastMs FROM ${table}`);
}
for (const table of ['AnalyticsDailyCore', 'AnalyticsHourlyCore', 'AnalyticsDailyDimension', 'AnalyticsDailyMeasurement', 'AnalyticsObservation']) {
  result.analyticsRows[table] = scalar(`SELECT COUNT(*) n FROM ${table}`).n.toString();
}
console.log(JSON.stringify(result, (_key, value) => typeof value === 'bigint' ? value.toString() : value, 2));
db.close();
