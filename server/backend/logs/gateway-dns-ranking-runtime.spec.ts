import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('DNS ranking recovery yields safely when Next.js timer patch is loaded twice', () => {
  const script = `
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { spawnSync } = require('node:child_process');
    const Database = require('better-sqlite3');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudgate-ranking-next-'));
    const file = path.join(directory, 'ranking.db');
    process.env.DATABASE_URL = 'file:' + file;
    (async () => {
      let prisma;
      try {
        const init = spawnSync(process.execPath, ['scripts/init-sqlite.js'], {
          cwd: process.cwd(), env: process.env, encoding: 'utf8',
        });
        if (init.status !== 0) throw new Error(init.stderr);
        const db = new Database(file);
        const at = Date.now() - 2 * 3_600_000;
        db.prepare('INSERT INTO CloudflareDNSLog (id,sourceAccountId,eventTimeMs,datetime,query,decision,blocked,policy_uuid) VALUES (?,?,?,?,?,?,?,?)')
          .run('ranking-next-test', 'a'.repeat(32), at, new Date(at).toISOString(), 'example.test', 'blockedRule', 1, 'policy-1');
        db.close();
        const hook = require.resolve('next/dist/server/node-environment-extensions/fast-set-immediate.external');
        require(hook);
        delete require.cache[hook];
        require(hook);
        const { PrismaService } = require('./server/backend/prisma.service.ts');
        const { refreshDnsPolicyRankings } = require('./server/backend/logs/gateway-dns-ranking.ts');
        prisma = new PrismaService();
        await prisma.$connect();
        const result = await refreshDnsPolicyRankings(prisma, 'a'.repeat(32), new Date(), () => false);
        if (result !== 'refreshed') throw new Error('Ranking recovery did not complete: ' + result);
      } finally {
        if (prisma) await prisma.$disconnect();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['--require', 'ts-node/register/transpile-only', '-e', script], {
    cwd: process.cwd(), env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.server.json' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
