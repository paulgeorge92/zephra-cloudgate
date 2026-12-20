import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { PrismaService } from '../prisma.service';
import { reportBounds, reportDate } from './analytics-dirty';
import { buildAnalyticsDate } from './analytics-worker';
import { historicalServiceMatcher, endpointKey, exactPublicAlias } from './analytics-service-matching';
import { readVerifiedMappings, publishMappingObservations, reviewOwnerMapping } from './analytics-mapping-lifecycle';
import { readAnalyticsOverview, readAnalyticsRanking, readAnalyticsDetails, readAnalyticsDiagnostics, readAnalyticsEntities, readAnalyticsSecurity, readAnalyticsInternet } from './analytics-readiness-query';
import { queryBackgroundAnalytics } from './analytics-query';
const account = 'b'.repeat(32), token = 'readiness-token';
const day = 86400000n;
test('historical attribution requires verified time, exact evidence and independent route', () => {
    const row = (applicationId: string, kind: string, normalizedKey: string, validFromMs = 10n, verifiedThroughMs = 100n, provenance = 'provider') => ({ applicationId, kind, normalizedKey, validFromMs, verifiedThroughMs, provenance });
    const match = historicalServiceMatcher([row('a', 'host', 'photos.example.test'), row('b', 'endpoint', '192.0.2.1:443'), row('a', 'aud', 'real-aud'),
        row('a', 'host', 'origin.example.test'), row('a', 'endpoint', 'origin.example.test:8080'),
        row('', 'coverage', 'complete'), row('c', 'host', 'photos.example.test', 100n, 200n, 'owner')], [{ id: 'c', publicUrl: 'photos.example.test', destinationUrl: 'http://192.0.2.4:90' }]);
    assert.deepEqual(match([{ names: ['PHOTOS.example.test.'], at: 50n, route: 'INTERNET' }]), { key: 'app:a', evidence: 'provider-verified' });
    assert.equal(match([{ names: ['photos.example.test'], at: 1n }]).key, 'unknown:service');
    assert.equal(match([{ names: ['photos.example.test'], at: 150n }]).evidence, 'owner-verified');
    assert.equal(match([{ names: ['photos.example.test'], address: '192.0.2.1', port: 443, at: 50n }]).key, 'ambiguous:service');
    assert.equal(match([{ names: [], audience: 'real-aud', at: 50n }]).key, 'app:a');
    assert.equal(match([{ names: ['origin.example.test'], at: 50n }]).key, 'app:a');
    assert.equal(match([{ names: [], address: '192.0.2.1', port: 443, at: 50n }]).key, 'app:b');
    assert.equal(match([{ names: ['origin.example.test'], at: 1n }]).key, 'unknown:service');
    assert.equal(match([{ names: [], audience: 'a', at: 50n }]).key, 'unknown:service');
    assert.equal(match([{ names: ['outside.example.test'], route: 'INTERNET', at: 50n }]).key, 'other:internet');
    assert.equal(match([{ names: ['outside.example.test'], route: 'CFD_TUNNEL', at: 50n }]).key, 'other:private');
    assert.equal(match([{ names: ['notphotos.example.test'], route: 'INTERNET', at: 1n }]).key, 'unknown:service');
    assert.equal(endpointKey('192.0.2.1'), null);
    assert.equal(endpointKey('https://[2001:db8::1]'), '2001:db8::1:443');
    assert.equal(exactPublicAlias('https://example.test/path'), null);
    const sharedOrigin = historicalServiceMatcher([
        row('a', 'host', 'shared.internal'), row('a', 'endpoint', 'shared.internal:8080'),
        row('b', 'host', 'shared.internal'), row('b', 'endpoint', 'shared.internal:9090'),
    ], []);
    assert.equal(sharedOrigin([{ names: ['shared.internal'], at: 50n }]).key, 'ambiguous:service');
    assert.equal(sharedOrigin([{ names: ['shared.internal'], port: 8080, at: 50n }]).key, 'app:a');
});
test('provider metadata verifies ingress aliases, private exact routes and real Access audience', async () => {
    const cloudflare = { getTunnelConfig: async () => ({ success: true, result: { config: { ingress: [{ hostname: 'photos.example.test', service: 'http://192.0.2.1:8080' }, { hostname: 'vault.example.test', service: 'http://origin.example.test:8080' }] } } }),
        getAllAccessApps: async () => [{ id: 'access-id', aud: 'actual-audience', type: 'self_hosted' }],
        getAllPrivateNetworks: async () => [{ network: '192.0.2.2/32', tunnel_id: 'tun', deleted_at: null }],
        getAllPrivateHostnameRoutes: async () => [{ hostname: 'internal.example.test', tunnel_id: 'tun', deleted_at: null }] };
    const apps = [{ id: 'photos', name: 'Photos', publicUrl: 'photos.example.test', destinationUrl: 'http://192.0.2.1:8080', accessAppId: 'access-id', tunnelId: 'tun', exposureType: 'PUBLIC' },
        { id: 'vault', name: 'Vault', publicUrl: 'vault.example.test', destinationUrl: 'http://origin.example.test:8080', accessAppId: null, tunnelId: 'tun', exposureType: 'PUBLIC' },
        { id: 'private', name: 'Private', publicUrl: null, destinationUrl: 'https://192.0.2.2', accessAppId: null, tunnelId: 'tun', exposureType: 'WARP' },
        { id: 'private-host', name: 'Internal', publicUrl: null, destinationUrl: 'https://internal.example.test', accessAppId: null, tunnelId: 'tun', exposureType: 'WARP' }];
    const mappings = await readVerifiedMappings(cloudflare as never, apps);
    assert(mappings.some(x => x.kind === 'aud' && x.normalizedKey === 'actual-audience'));
    assert(mappings.some(x => x.kind === 'host' && x.applicationId === 'photos'));
    assert(mappings.some(x => x.kind === 'endpoint' && x.applicationId === 'photos' && x.normalizedKey === '192.0.2.1:8080'));
    assert(mappings.some(x => x.kind === 'endpoint' && x.applicationId === 'vault' && x.normalizedKey === 'origin.example.test:8080'));
    assert(mappings.some(x => x.kind === 'host' && x.applicationId === 'vault' && x.normalizedKey === 'origin.example.test'));
    assert(mappings.some(x => x.kind === 'endpoint' && x.normalizedKey === '192.0.2.2:443'));
    assert(mappings.some(x => x.kind === 'endpoint' && x.applicationId === 'private-host' && x.normalizedKey === 'internal.example.test:443'));
    assert(mappings.some(x => x.kind === 'host' && x.applicationId === 'private-host' && x.normalizedKey === 'internal.example.test'));
    assert(mappings.some(x => x.kind === 'coverage'));
    await assert.rejects(readVerifiedMappings({ ...cloudflare, getTunnelConfig: async () => ({ success: false }) } as never, apps));
});
test('published overview reconciles exact scheduled windows, names, filters, ranking and revisions on SQLite', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cloudgate-u15-'));
    const file = join(dir, 'analytics.db');
    const old = process.env.DATABASE_URL;
    let prisma: PrismaService | undefined;
    let db: Database.Database | undefined;
    try {
        const init = spawnSync(process.execPath, [resolve('scripts/init-sqlite.js')], { cwd: resolve('.'), env: { ...process.env, DATABASE_URL: 'file:' + file }, encoding: 'utf8' });
        assert.equal(init.status, 0, init.stderr);
        db = new Database(file);
        const yesterday = reportDate(BigInt(Date.now()) - day), end = reportBounds(yesterday).start + 5n * 3600000n + 15n * 60000n, start = end - day;
        const first = reportDate(start), last = reportDate(end - 1n);
        const now = new Date().toISOString();
        db.prepare('INSERT INTO AnalyticsState(accountId,leaseToken,leaseUntilMs) VALUES(?,?,?)').run(account, token, Date.now() + 180000);
        for (const date of [first, last])
            db.prepare('INSERT INTO AnalyticsPartition(accountId,reportDate,sourceRevision,status) VALUES(?,?,1,\'dirty\')').run(account, date);
        for (const source of ['dns', 'network', 'http', 'sessions'])
            db.prepare(`INSERT INTO GatewayLogExplorerWindow(accountId,category,kind,endMs,startMs,availableFromMs,cursorAt,status,runId,startedAt,finishedAt)
      VALUES (?,?,'scheduled',?,?,?,?,'SUCCESS','fixture',?,?)`).run(account, source, end, start, start, now, now, now);
        db.prepare(`INSERT INTO Application(id,name,destinationType,destinationUrl,publicUrl,exposureType,createdAt,updatedAt) VALUES ('a','Photos','IP','https://192.0.2.1','photos.example.test','PUBLIC',?,?)`).run(now, now);
        db.prepare(`INSERT INTO User(id,name,email,role,createdAt,updatedAt) VALUES ('local','Alex','alex@example.test','MEMBER',?,?)`).run(now, now);
        const map = db.prepare(`INSERT INTO AnalyticsApplicationMapping(id,accountId,applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance) VALUES (?,?,?,?,?,?,?,?)`);
        map.run('m1', account, 'a', 'host', 'photos.example.test', start, end, 'owner');
        map.run('m2', account, '', 'coverage', 'complete', start, end, 'provider');
        map.run('m3', account, 'b', 'host', 'shared.example.test', start, end, 'provider');
        map.run('m4', account, 'a', 'host', 'shared.example.test', start, end, 'provider');
        const session = db.prepare(`INSERT INTO CloudflareNetworkSession(id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,userId,deviceId,email,deviceName,bytesSent,bytesReceived,resolvedFqdn,offramp,clientTcpHandshakeMs)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const add = (id: string, at: bigint, host: string, route: string, user: string, email: string, up: number | null, down: number) => session.run(id, account, at, now, now, id, at, user, 'device-1', email, 'Recorded device', up, down, host, route, 25);
        add('s1', start + 60000n, 'photos.example.test', 'INTERNET', 'one', ' ALEX@example.test ', 5, 100);
        add('s2', end - 60000n, 'external.example.test', 'INTERNET', 'two', 'other@example.test', 10, 200);
        add('s3', end - 120000n, 'private.example.test', 'WARP', 'two', 'other@example.test', null, 300);
        add('s4', end - 180000n, 'shared.example.test', 'INTERNET', 'one', 'alex@example.test', 20, 400);
        add('s5', end - 240000n, 'unknown.example.test', 'UNKNOWN', 'one', 'alex@example.test', 25, 500);
        add('outside', end + 60000n, 'photos.example.test', 'INTERNET', 'one', 'alex@example.test', 999, 999);
        const event = db.prepare(`INSERT INTO CloudflareDNSLog(id,sourceAccountId,eventTimeMs,datetime,query,decision,user_id,device_id,email,policy_uuid,loggedPolicyName) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
        for (let i = 0; i < 8; i++)
            event.run('dns' + i, account, start + BigInt(i + 1) * 1000n, now, i < 5 ? 'top.example.test' : 'other.example.test', i < 5 ? 'allowedRule' : 'blockedRule', 'one', 'device-1', 'alex@example.test', 'p1', 'Recorded policy');
        db.prepare(`UPDATE CloudflareDNSLog SET query_category_ids='[117,131]' WHERE id='dns5'`).run();
        db.prepare(`UPDATE CloudflareNetworkSession SET protocol='TCP',connectionCloseReason='ORIGIN_ERROR' WHERE id='s1'`).run();
        db.close();
        db = undefined;
        for (const date of [first, last])
            assert.equal(buildAnalyticsDate(file, account, date, token).status, 'published');
        process.env.DATABASE_URL = 'file:' + file;
        prisma = new PrismaService();
        await prisma.$connect();
        const query = { preset: '24h' };
        const result = await readAnalyticsOverview(prisma, account, query);
        assert.equal(result.scope.status, 'published');
        assert.equal(result.scope.from, new Date(Number(start)).toISOString());
        assert.equal(result.scope.to, new Date(Number(end)).toISOString());
        assert.equal(result.composition.reduce((n, r) => n + BigInt(r.downloadBytes), 0n), 1500n);
        assert.equal(result.composition.reduce((n, r) => n + BigInt(r.uploadBytes), 0n), 60n);
        assert.deepEqual(result.composition.map(r => r.events), ['1', '1', '1', '1', '1']);
        assert.equal(result.bandwidth.knownUpload, '4');
        assert.equal(result.totals.filter(row => row.dataset === 'sessions').reduce((sum, row) => sum + BigInt(row.downloadBytes), 0n), 1500n);
        assert.equal(result.totals.filter(row => row.dataset === 'sessions').reduce((sum, row) => sum + BigInt(row.uploadBytes), 0n), 60n);
        assert.equal(result.activeUsers, 2);
        assert.equal(result.activeDevices, 1);
        assert.deepEqual(result.protection.find(r => r.dataset === 'dns'), { dataset: 'dns', blocked: '3', knownOutcomes: '8', unknownOutcomes: '0', threatCategoryBlocks: '1', unknownThreatEvidence: '2' });
        const members = result.rankings.find(x => x.dimension === 'user')!;
        assert.equal(members.entries.find(x => x.key === 'cf-user:one')?.label, 'Alex');
        assert.equal(members.entries.find(x => x.key === 'cf-user:two')?.label, 'other@example.test');
        const member = await readAnalyticsOverview(prisma, account, { ...query, userKey: 'cf-user:one', deviceKey: 'cf-device:device-1' });
        assert.equal(member.composition.reduce((n, r) => n + BigInt(r.downloadBytes), 0n), 1000n);
        const rank = await readAnalyticsRanking(prisma, account, { ...query, dimension: 'host', dataset: 'dns', metric: 'blocked', limit: '1' });
        assert.equal(rank.entries[0].key, 'other.example.test');
        assert(rank.nextCursor);
        const next = await readAnalyticsRanking(prisma, account, { ...query, dimension: 'host', dataset: 'dns', metric: 'blocked', limit: '1', cursor: rank.nextCursor! });
        assert.equal(next.entries[0].key, 'top.example.test');
        const details = await readAnalyticsDetails(prisma, account, 'user', 'cf-user:one', query);
        assert.equal(details.logDrilldown?.params.userId, 'one');
        assert(details.heatmap.length > 0);
        const diag = await readAnalyticsDiagnostics(prisma, account, query);
        assert.equal(diag.measurements.find(x => x.measure === 'clientTcpHandshakeMs')?.average, 25);
        assert.equal(diag.rankings.find(x => x.dimension === 'tcpCloseOutcome')?.entries.find(x => x.key === 'error')?.events, '1');
        const security = await readAnalyticsSecurity(prisma, account, { ...query, dataset: 'dns', context: 'policy', contextKey: 'p1' });
        assert.equal(security.protection.find(r => r.dataset === 'dns')?.threatCategoryBlocks, '1');
        const entities = await readAnalyticsEntities(prisma, account, { ...query, dimension: 'user' });
        assert.deepEqual('directory' in entities ? entities.directory?.[0].observedIdentityKeys : [], ['cf-user:one']);
        const internet=await readAnalyticsInternet(prisma,account,query);
        assert.equal(internet.bandwidth?.downloadBytes,'200');
        assert.equal(internet.observedInternetRoute?.bandwidth.downloadBytes,'700');
        assert.equal(internet.observedInternetRoute?.bandwidth.uploadBytes,'35');
        assert.equal(internet.observedInternetRoute?.bandwidth.events,'3');
        assert.equal(internet.observedInternetRoute?.series.reduce((sum, row) => sum + BigInt(row.downloadBytes), 0n), 700n);
        const selectedHost=await readAnalyticsInternet(prisma,account,{...query,context:'host',contextKey:'external.example.test'});
        assert.equal(selectedHost.bandwidth?.downloadBytes,'200');
        const categoryFiltered=await readAnalyticsInternet(prisma,account,{...query,context:'category',contextKey:'117'});
        assert.equal(categoryFiltered.bandwidth,null);
        await prisma.user.update({ where: { id: 'local' }, data: { name: 'Renamed' } });
        const renamed = await readAnalyticsOverview(prisma, account, query);
        assert.equal(renamed.rankings.find(x => x.dimension === 'user')?.entries.find(x => x.key === 'cf-user:one')?.label, 'Renamed');
        assert.notEqual(renamed.scope.revision, result.scope.revision);
        await assert.rejects(readAnalyticsRanking(prisma, account, { ...query, dimension: 'host', dataset: 'dns', metric: 'blocked', limit: '1', cursor: rank.nextCursor! }));
        await prisma.analyticsPartition.update({ where: { accountId_reportDate: { accountId: account, reportDate: last } }, data: { sourceRevision: { increment: 1 }, status: 'dirty' } });
        const stale = await readAnalyticsOverview(prisma, account, query);
        assert.equal(stale.scope.status, 'stale');
        assert.deepEqual(stale.composition, result.composition);
        const legacy = await queryBackgroundAnalytics(prisma, account, { start: first, end: last, kind: 'domain', dataset: 'dns' });
        assert.equal(legacy.totals.filter(r => r.dataset === 'dns').reduce((n, r) => n + BigInt(r.events), 0n), 8n);
        // Mapping renewal extends only the observed interval. A removed key retains its prior verified end.
        await publishMappingObservations(prisma, account, token, [{ applicationId: 'a', kind: 'host', normalizedKey: 'new.example.test', historicalName: 'Photos' }], end + 1000n, 'new-hash');
        const oldMapping = await prisma.analyticsApplicationMapping.findUniqueOrThrow({ where: { id: 'm3' } });
        assert.equal(oldMapping.verifiedThroughMs, end);
        assert.equal(oldMapping.retiredAtMs, end + 1000n);
        const created = await prisma.analyticsApplicationMapping.findFirstOrThrow({ where: { normalizedKey: 'new.example.test' } });
        assert.equal(created.validFromMs, end + 1000n);
        const draft={applicationId:'a',kind:'host',normalizedKey:'photos.example.test',from:new Date(Number(start-3600000n)).toISOString(),to:new Date(Number(start)).toISOString()};
        const preview=await reviewOwnerMapping(prisma,account,draft);
        assert.equal(preview.recorded,false);
        await assert.rejects(reviewOwnerMapping(prisma,account,{...draft,confirmation:'incorrect'}));
        const confirmed=await reviewOwnerMapping(prisma,account,{...draft,confirmation:preview.confirmation});
        assert.equal(confirmed.recorded,true);
        assert.equal((await reviewOwnerMapping(prisma,account,{...draft,confirmation:preview.confirmation})).recorded,true);
        assert.equal(await prisma.analyticsApplicationMapping.count({where:{accountId:account,id:'owner:'+preview.confirmation}}),1);
    }
    finally {
        db?.close();
        await prisma?.$disconnect();
        if (old === undefined)
            delete process.env.DATABASE_URL;
        else
            process.env.DATABASE_URL = old;
        rmSync(dir, { recursive: true, force: true });
    }
});
