import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { buildAnalyticsDate } from './analytics-worker';
import { reportBounds, reportDate } from './analytics-dirty';
import { serviceMatcher } from './analytics-service-matching';

test('analytics partitions use Kolkata half-open days', () => {
  assert.equal(reportDate(BigInt(Date.parse('2026-12-10T18:29:59Z'))), '2026-12-10');
  assert.equal(reportDate(BigInt(Date.parse('2026-12-10T18:30:00Z'))), '2026-12-11');
  assert.equal(reportBounds('2026-12-11').start, BigInt(Date.parse('2026-12-10T18:30:00Z')));
});

test('service identity requires one exact configured hostname or IP and port', () => {
  const match = serviceMatcher([
    { id: 'photos', publicUrl: '["https://photos.example.com"]', destinationUrl: 'http://192.168.1.10:8080' },
    { id: 'other', publicUrl: '["https://other.example.com"]', destinationUrl: 'http://192.168.1.10:9090' },
  ]);
  assert.equal(match(['photos.example.com.']), 'app:photos');
  assert.equal(match([], '192.168.1.10', 8080), 'app:photos');
  assert.equal(match(['photos.example.com'], '192.168.1.10', 9090), 'ambiguous:service');
  assert.equal(match(['third.example.com'], '192.168.1.10', 80), 'unknown:service');
});

test('verified origins attribute DNS, Network, HTTP and one completed session without duplicating bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudgate-origin-attribution-'));
  const file = join(dir, 'analytics.db');
  const account = 'd'.repeat(32);
  const at = BigInt(Date.parse('2026-12-11T01:00:00Z'));
  const token = 'origin-test';
  try {
    const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8',
    });
    assert.equal(init.status, 0, init.stderr);
    const db = new Database(file);
    try {
      db.prepare('INSERT INTO AnalyticsState(accountId,leaseToken,leaseUntilMs) VALUES (?,?,?)').run(account, token, Date.now() + 120000);
      db.prepare('INSERT INTO AnalyticsPartition(accountId,reportDate,sourceRevision) VALUES (?,?,1)').run(account, '2026-12-11');
      db.prepare(`INSERT INTO Application(id,name,destinationType,destinationUrl,exposureType,createdAt,updatedAt)
        VALUES ('vault','Vault','URI','http://origin.example.test:8080','PUBLIC',?,?)`).run(new Date().toISOString(),new Date().toISOString());
      const map = db.prepare(`INSERT INTO AnalyticsApplicationMapping(id,accountId,applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance)
        VALUES (?,?,?,?,?,?,?,'owner')`);
      map.run('origin-host',account,'vault','host','origin.example.test',at-1000n,at+1000n);
      map.run('origin-endpoint',account,'vault','endpoint','192.0.2.55:8080',at-1000n,at+1000n);
      db.prepare(`INSERT INTO CloudflareNetworkSession(id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,bytesSent,bytesReceived,originIp,originPort)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('session',account,at,new Date(Number(at)).toISOString(),new Date().toISOString(),'linked',at,100,900,'192.0.2.55',8080);
      db.prepare(`INSERT INTO CloudflareDNSLog(id,sourceAccountId,eventTimeMs,datetime,query,decision)
        VALUES (?,?,?,?,?,?)`).run('dns',account,at,new Date(Number(at)).toISOString(),'origin.example.test','allow');
      db.prepare(`INSERT INTO CloudflareNetworkLog(id,sourceAccountId,eventTimeMs,datetime,session_id,logSource,destination_ip,destination_port,action_name)
        VALUES (?,?,?,?,?,?,?,?,?)`).run('network',account,at,new Date(Number(at)).toISOString(),'linked','log_explorer','192.0.2.55',8080,'allow');
      db.prepare(`INSERT INTO CloudflareHTTPLog(id,sourceAccountId,eventTimeMs,datetime,session_id,logSource,http_host,destination_ip,destination_port,action_name)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run('http',account,at,new Date(Number(at)).toISOString(),'linked','log_explorer','unrelated.example.test','192.0.2.55',8080,'allow');
      assert.equal(buildAnalyticsDate(file,account,'2026-12-11',token).status,'published');
      const rows=db.prepare(`SELECT dataset,dimensionKey,sum(eventCount) AS events,sum(uploadBytes) AS upload,sum(downloadBytes) AS download
        FROM AnalyticsDailyDimension WHERE kind='service' GROUP BY dataset,dimensionKey ORDER BY dataset`).all() as {
          dataset:string;dimensionKey:string;events:number;upload:number;download:number;
        }[];
      assert.deepEqual(rows.map(row=>[row.dataset,row.dimensionKey,row.events]),[
        ['dns','app:vault',1],['http','app:vault',1],['network','app:vault',1],['sessions','app:vault',1],
      ]);
      assert.deepEqual(rows.find(row=>row.dataset==='sessions')&&{
        upload:rows.find(row=>row.dataset==='sessions')!.upload,
        download:rows.find(row=>row.dataset==='sessions')!.download,
      },{upload:100,download:900});
      assert.equal(rows.filter(row=>row.dataset!=='sessions').reduce((sum,row)=>sum+row.upload+row.download,0),0);
    } finally { db.close(); }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('rebuilding a day counts session bytes once and replaces stale dimension rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudgate-analytics-'));
  const file = join(dir, 'analytics.db');
  const account = 'a'.repeat(32);
  const day = '2026-12-11';
  const at = BigInt(Date.parse('2026-12-11T01:00:00Z'));
  const token = 'analytics-test';
  try {
    const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8',
    });
    assert.equal(init.status, 0, init.stderr);
    const db = new Database(file);
    try {
      db.prepare('INSERT INTO AnalyticsState (accountId,leaseToken,leaseUntilMs) VALUES (?,?,?)').run(account, token, Date.now() + 120000);
      db.prepare('INSERT INTO AnalyticsPartition (accountId,reportDate,sourceRevision) VALUES (?,?,1)').run(account, day);
      db.prepare(`INSERT INTO Application (id,name,destinationType,destinationUrl,exposureType,publicUrl,createdAt,updatedAt)
        VALUES (?,?,?,?,?,?,?,?)`).run('photos', 'Photos', 'IP', 'http://192.168.1.10:8080', 'PUBLIC',
        '["https://photos.example.com"]', new Date().toISOString(), new Date().toISOString());
      db.prepare(`INSERT INTO AnalyticsApplicationMapping(id,accountId,applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance)
        VALUES ('verified-photos',?,'photos','host','photos.example.com',?,?,'owner')`).run(account,at-1000n,at+1000n);
      db.prepare(`INSERT INTO CloudflareNetworkSession (id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,bytesSent,bytesReceived)
        VALUES (?,?,?,?,?,?,?,?,?)`).run('session-1', account, at, new Date(Number(at)).toISOString(), new Date().toISOString(), 'cf-session', at, 100, 900);
      db.prepare(`UPDATE CloudflareNetworkSession SET resolvedFqdn = 'photos.example.com', durationMs = 1200, clientTcpHandshakeMs = 50 WHERE id = 'session-1'`).run();
      db.prepare(`INSERT INTO CloudflareDNSLog (id,sourceAccountId,eventTimeMs,datetime,query,response_time_ms,is_response_cached,decision)
        VALUES (?,?,?,?,?,?,?,?)`).run('dns-1', account, at, new Date(Number(at)).toISOString(), 'photos.example.com', 42, 1, 'allow');
      for (let index = 0; index < 10; index++) {
        db.prepare(`INSERT INTO CloudflareHTTPLog (id,sourceAccountId,eventTimeMs,datetime,session_id,application_ids,action_name,http_host,logSource)
          VALUES (?,?,?,?,?,?,?,?,?)`).run('http-' + index, account, at, new Date(Number(at)).toISOString(), 'cf-session', '[7]', 'allow', 'photos.example.com', 'log_explorer');
      }
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      const core = db.prepare(`SELECT eventCount,uploadBytes,downloadBytes FROM AnalyticsDailyCore WHERE dataset = 'sessions'`).get() as {
        eventCount: number; uploadBytes: number; downloadBytes: number;
      };
      assert.deepEqual(core, { eventCount: 1, uploadBytes: 100, downloadBytes: 900 });
      assert.deepEqual(db.prepare(`SELECT dimensionKey,eventCount,uploadBytes FROM AnalyticsDailyDimension
        WHERE kind = 'attributedApplication'`).get(), { dimensionKey: '7', eventCount: 1, uploadBytes: 100 });
      assert.deepEqual(db.prepare(`SELECT dimensionKey,downloadBytes FROM AnalyticsDailyDimension
        WHERE kind = 'service' AND dataset = 'sessions'`).get(), { dimensionKey: 'app:photos', downloadBytes: 900 });
      assert.deepEqual(db.prepare(`SELECT sampleCount,sampleSum FROM AnalyticsDailyMeasurement WHERE measure = 'responseTimeMs'`).get(),
        { sampleCount: 1, sampleSum: 42 });
      assert.deepEqual(db.prepare(`SELECT sampleCount,sampleSum FROM AnalyticsDailyMeasurement WHERE measure = 'cacheHit'`).get(),
        { sampleCount: 1, sampleSum: 1 });
      assert.equal(db.prepare(`SELECT sum(eventCount) n FROM AnalyticsDailyCore WHERE dataset = 'http'`).get().n, 10);
      db.prepare(`DELETE FROM CloudflareHTTPLog WHERE id = 'http-0'`).run();
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      assert.equal(db.prepare(`SELECT sum(eventCount) n FROM AnalyticsDailyCore WHERE dataset = 'http'`).get().n, 9);
      assert.equal(db.prepare(`SELECT sum(uploadBytes) n FROM AnalyticsDailyCore WHERE dataset = 'sessions'`).get().n, 100);
      db.prepare(`INSERT INTO CloudflareHTTPLog
        (id,sourceAccountId,eventTimeMs,datetime,session_id,application_ids,action_name,logSource)
        VALUES (?,?,?,?,?,?,?,?)`).run('http-other-app', account, at, new Date(Number(at)).toISOString(),
        'cf-session', '[8]', 'allow', 'log_explorer');
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      assert.equal(db.prepare(`SELECT dimensionKey FROM AnalyticsDailyDimension WHERE kind = 'attributedApplication'`).get().dimensionKey,
        'ambiguous');
      db.prepare(`UPDATE CloudflareNetworkSession SET userId = 'member-1' WHERE id = 'session-1'`).run();
      db.prepare(`UPDATE CloudflareHTTPLog SET user_id = 'another-member' WHERE id = 'http-other-app'`).run();
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      assert.equal(db.prepare(`SELECT dimensionKey FROM AnalyticsDailyDimension WHERE kind = 'attributedApplication'`).get().dimensionKey,
        '7');
      db.prepare(`INSERT INTO CloudflareNetworkSession
        (id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,bytesSent,bytesReceived,userId,resolvedFqdn)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('session-2', account, at, new Date(Number(at)).toISOString(),
        new Date().toISOString(), 'cf-session', at, 100, 900,'member-1','photos.example.com');
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      assert.equal(db.prepare(`SELECT count(*) n FROM AnalyticsDailyCore WHERE dataset = 'sessions'`).get().n, 1);
      db.prepare(`UPDATE CloudflareNetworkSession SET bytesSent=200 WHERE id='session-2'`).run();
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'published');
      assert.equal(db.prepare(`SELECT count(*) n FROM AnalyticsDailyCore WHERE dataset = 'sessions'`).get().n, 0);
      const beforeStale = db.prepare(`SELECT publishedRevision FROM AnalyticsPartition WHERE accountId = ? AND reportDate = ?`).get(account, day).publishedRevision;
      db.prepare(`UPDATE AnalyticsPartition SET sourceRevision = sourceRevision + 1, status = 'dirty'`).run();
      db.prepare(`UPDATE AnalyticsState SET leaseToken = 'other-worker' WHERE accountId = ?`).run(account);
      assert.equal(buildAnalyticsDate(file, account, day, token).status, 'stale');
      assert.equal(db.prepare(`SELECT publishedRevision FROM AnalyticsPartition WHERE accountId = ? AND reportDate = ?`).get(account, day).publishedRevision,
        beforeStale);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
