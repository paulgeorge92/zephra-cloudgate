/* eslint-disable @typescript-eslint/no-require-imports -- Standalone disposable SQLite benchmark. */
const { mkdtempSync, rmSync, statSync, statfsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { Worker } = require('node:worker_threads');
const Database = require('better-sqlite3');
const assert = require('node:assert/strict');

const count = Number(process.argv[2] ?? 1_200_000);
if (!Number.isInteger(count) || count < 365 || count > 20_000_000) throw Error('Specify 365–20,000,000 synthetic DNS rows.');
const directory = mkdtempSync(join(tmpdir(), 'cloudgate-u15-bench-'));
const file = join(directory, 'bench.db');
const account = 'a'.repeat(32), token = 'benchmark', day = 86400000n;
const startCpu = process.cpuUsage(), startWall = performance.now();
let peakRss = process.memoryUsage().rss;
const memory = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };
process.env.TS_NODE_PROJECT = resolve('tsconfig.server.json');
require('ts-node/register/transpile-only');
const { reportDate, reportBounds } = require('../server/backend/analytics/analytics-dirty.ts');
const { buildAnalyticsDate } = require('../server/backend/analytics/analytics-worker.ts');
const { analyticsWorkerRuntime } = require('../server/backend/analytics/analytics-worker-runtime.ts');
const { PrismaService } = require('../server/backend/prisma.service.ts');
const { readAnalyticsOverview, readAnalyticsRanking } = require('../server/backend/analytics/analytics-readiness-query.ts');
const pctl = (rows, p) => [...rows].sort((a, b) => a-b)[Math.ceil(rows.length*p)-1];
async function sample(fn, n=10) {
  const times=[];
  for(let i=0;i<n;i++){const at=performance.now(); await fn(); times.push(performance.now()-at); memory();}
  return {samples:n,firstMs:+times[0].toFixed(2),p50Ms:+pctl(times,.5).toFixed(2),p95Ms:+pctl(times,.95).toFixed(2)};
}

async function run(){
  let db,prisma;
  try {
    const free=statfsSync(directory,{bigint:true});
    if(free.bavail*free.bsize<BigInt(count)*1800n+512000000n)throw Error('Insufficient disk space for disposable benchmark.');
    const init=spawnSync(process.execPath,[resolve('scripts/init-sqlite.js')],{env:{...process.env,DATABASE_URL:'file:'+file},encoding:'utf8'});
    assert.equal(init.status,0,init.stderr);
    db=new Database(file);db.pragma('journal_mode=WAL');db.pragma('synchronous=NORMAL');
    const today=reportDate(BigInt(Date.now())),last=reportBounds(today).start-day,first=last-364n*day;
    const dates=Array.from({length:365},(_,i)=>reportDate(first+BigInt(i)*day)),slotEnd=last+5n*3600000n+15n*60000n,now=new Date().toISOString();
    db.prepare('INSERT INTO AnalyticsState(accountId,leaseToken,leaseUntilMs) VALUES(?,?,?)').run(account,token,Date.now()+7200000);
    const partition=db.prepare("INSERT INTO AnalyticsPartition(accountId,reportDate,sourceRevision,status) VALUES(?,?,1,'dirty')");
    const window=db.prepare(`INSERT INTO GatewayLogExplorerWindow(accountId,category,kind,endMs,startMs,availableFromMs,cursorAt,status,runId,startedAt,finishedAt) VALUES (?,?,'scheduled',?,?,?,?,'SUCCESS','benchmark',?,?)`);
    db.prepare(`INSERT INTO AnalyticsApplicationMapping(id,accountId,applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance) VALUES ('coverage',?,'','coverage','complete',?,?,'owner')`).run(account,first-day,slotEnd);
    db.prepare(`INSERT INTO AnalyticsApplicationMapping(id,accountId,applicationId,kind,normalizedKey,validFromMs,verifiedThroughMs,provenance) VALUES ('mapping',?,'fixture-app','host','service.example.test',?,?,'owner')`).run(account,first-day,slotEnd);
    db.prepare(`INSERT INTO Application(id,name,destinationType,destinationUrl,publicUrl,exposureType,createdAt,updatedAt) VALUES ('fixture-app','Fixture service','IP','https://192.0.2.1','service.example.test','PUBLIC',?,?)`).run(now,now);
    const dns=db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n+1 < ?) INSERT INTO CloudflareDNSLog(id,sourceAccountId,eventTimeMs,datetime,query,decision,blocked,user_id,device_id,email,policy_uuid,response_time_ms,is_response_cached,query_category_ids,query_application_ids)
      SELECT ?||'-dns-'||n,?,?+CAST(n*86400000.0/? AS INTEGER),?, 'host-'||(n%120)||'.domain-'||(n%250)||'.example.test',CASE WHEN n%11=0 THEN 'blockedRule' ELSE 'allowedRule' END,n%11=0,'user-'||(n%5),'device-'||(n%10),'member-'||(n%5)||'@example.test','policy-'||(n%12),n%90,n%3=0,CASE WHEN n%11=0 THEN '[117,131]' ELSE '[7]' END,'[7]' FROM seq`);
    const session=db.prepare(`INSERT INTO CloudflareNetworkSession(id,sourceAccountId,eventTimeMs,sourceDatetime,importedAt,sessionId,sessionEndMs,userId,deviceId,email,deviceName,bytesSent,bytesReceived,resolvedFqdn,offramp,clientTcpHandshakeMs,connectionCloseReason,protocol) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const network=db.prepare(`INSERT INTO CloudflareNetworkLog(id,sourceAccountId,eventTimeMs,datetime,session_id,user_id,device_id,email,sni,destination_ip,destination_port,action_name,rule_id,application_ids,logSource,offramp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const http=db.prepare(`INSERT INTO CloudflareHTTPLog(id,sourceAccountId,eventTimeMs,datetime,session_id,user_id,device_id,email,http_host,action_name,rule_id,application_ids,logSource,offramp,http_status_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const seed=db.transaction((i,date)=>{
      const at=reportBounds(date).start; partition.run(account,date);
      const end=at+5n*3600000n+15n*60000n;
      for(const source of ['dns','network','http','sessions'])window.run(account,source,end,end-day,end-day,now,now,now);
      const n=Math.floor(count/365)+(i<count%365?1:0);dns.run(n,date,account,at,n,now);
      for(let j=0;j<200;j++){
        const id=`${date}-s${j}`,time=at+BigInt(j)*432000n,user=`user-${j%5}`,device=`device-${j%10}`,email=`member-${j%5}@example.test`,host=j%3===0?'service.example.test':`host-${j%120}.example.test`,route=j%7===0?'WARP':'INTERNET';
        session.run(id,account,time,now,now,id,time,user,device,email,device,1000+j,100000+j,host,route,j%80,j%12===0?'ORIGIN_ERROR':'ORIGIN_CLOSED','TCP');
        for(let k=0;k<2;k++)network.run(`${id}-n${k}`,account,time,now,id,user,device,email,host,'192.0.2.1',443,'allowedByRule','policy-1','[7]','log_explorer',route);
        http.run(`${id}-h`,account,time,now,id,user,device,email,host,j%12===0?'block':'allow','policy-2','[7]','log_explorer',route,j%12===0?403:200);
      }
    });
    let start=performance.now();for(let i=0;i<dates.length;i++){seed(i,dates[i]);if(i%60===0)console.log(`Seeded ${i+1}/365 dates`);}
    const seededMs=performance.now()-start;db.pragma('wal_checkpoint(TRUNCATE)');const sourceBytes=statSync(file).size;db.close();db=undefined;
    const buildTimes=[];for(const date of dates){start=performance.now();assert.equal(buildAnalyticsDate(file,account,date,token).status,'published');buildTimes.push(performance.now()-start);memory();if(buildTimes.length%60===0)console.log(`Published ${buildTimes.length}/365 dates`);}
    process.env.DATABASE_URL='file:'+file;prisma=new PrismaService();await prisma.$connect();
    const measures={};for(const preset of ['24h','7','30','90','365']){
      const query={preset};const result=await readAnalyticsOverview(prisma,account,query);assert.notEqual(result.scope.status,'unavailable');
      const sessions=result.totals.filter(r=>r.dataset==='sessions');assert.equal(sessions.reduce((n,r)=>n+BigInt(r.downloadBytes),0n),result.composition.reduce((n,r)=>n+BigInt(r.downloadBytes),0n));
      measures[preset]={status:result.scope.status,payloadBytes:Buffer.byteLength(JSON.stringify(result)),overview:await sample(()=>readAnalyticsOverview(prisma,account,query)),ranking:await sample(()=>readAnalyticsRanking(prisma,account,{...query,dimension:'domain',dataset:'dns',metric:'blocked',limit:'10'})),identityFiltered:await sample(()=>readAnalyticsOverview(prisma,account,{...query,userKey:'cf-user:user-1',deviceKey:'cf-device:device-1'}))};
    }
    const baseline=await readAnalyticsOverview(prisma,account,{preset:'7'});
    const date=reportDate(BigInt(Date.parse(baseline.scope.to))-1n);
    const fixed={preset:'custom',start:reportDate(BigInt(Date.parse(baseline.scope.from))),end:date};
    await prisma.analyticsPartition.update({where:{accountId_reportDate:{accountId:account,reportDate:date}},data:{sourceRevision:{increment:1},status:'dirty'}});
    const runtime=analyticsWorkerRuntime();const worker=new Worker(runtime.path,{execArgv:runtime.execArgv,workerData:{databasePath:file,accountId:account,date,token}});
    const completed=new Promise((resolve,reject)=>{worker.once('message',resolve);worker.once('error',reject);worker.once('exit',code=>{if(code!==0)reject(Error(`Worker exit ${code}`));});});
    const concurrent=await sample(async()=>{const result=await readAnalyticsOverview(prisma,account,fixed);assert.deepEqual(result.composition,baseline.composition);},10);
    const workerOutcome=await completed;assert.equal(workerOutcome.status,'published');
    db=new Database(file,{readonly:true});const counts={};for(const [source,table] of [['dns','CloudflareDNSLog'],['network','CloudflareNetworkLog'],['http','CloudflareHTTPLog'],['sessions','CloudflareNetworkSession']]){
      const raw=db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,derived=db.prepare('SELECT SUM(eventCount) n FROM AnalyticsDailyCore WHERE dataset=?').get(source).n;assert.equal(raw,derived);counts[source]={raw,derived};
    }
    const integrity=db.pragma('quick_check',{simple:true}),pageCount=db.pragma('page_count',{simple:true}),pageSize=db.pragma('page_size',{simple:true});assert.equal(integrity,'ok');
    const cpu=process.cpuUsage(startCpu);console.log(JSON.stringify({counts,seededMs:Math.round(seededMs),buildTotalMs:Math.round(buildTimes.reduce((n,x)=>n+x,0)),buildP95Ms:Math.round(pctl(buildTimes,.95)),sourceBytes,finalBytes:pageCount*pageSize,peakRssBytes:peakRss,cpuUserMs:cpu.user/1000,cpuSystemMs:cpu.system/1000,wallMs:Math.round(performance.now()-startWall),integrity,measures,concurrent,workerOutcome},null,2));
  }finally{db?.close();await prisma?.$disconnect();rmSync(directory,{recursive:true,force:true});}
}
run().catch(error=>{console.error(error);process.exitCode=1});
