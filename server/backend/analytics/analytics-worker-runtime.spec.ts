import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('the source analytics worker launches after Next.js installs its require hook', () => {
  const script = `
    require('next/dist/server/require-hook');
    const { Worker } = require('node:worker_threads');
    const { analyticsWorkerRuntime } = require('./server/backend/analytics/analytics-worker-runtime.ts');
    const runtime = analyticsWorkerRuntime();
    if (!runtime.path.endsWith('analytics-worker.ts')) throw new Error('Expected the source worker');
    if (runtime.execArgv.join(' ') !== '--require ts-node/register/transpile-only')
      throw new Error('The source worker must use the CommonJS TypeScript loader');
    const worker = new Worker(runtime.path, { execArgv: runtime.execArgv, workerData: {
      databasePath: './missing-analytics-worker-test.db', accountId: 'a'.repeat(32),
      date: '2026-12-01', token: 'test',
    } });
    worker.on('message', result => {
      if (result.status !== 'failed') throw new Error('The worker did not execute its entry point');
      worker.terminate();
    });
    worker.on('error', error => { throw error; });
  `;
  const result = spawnSync(process.execPath, ['--require', 'ts-node/register/transpile-only', '-e', script], {
    cwd: process.cwd(), env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.server.json' },
    encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
