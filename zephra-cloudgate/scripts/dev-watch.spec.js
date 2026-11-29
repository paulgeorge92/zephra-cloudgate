/* eslint-disable @typescript-eslint/no-require-imports -- The launcher and its test use CommonJS. */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('dev startup gives the SQLite initializer the selected database and propagates failure', (t) => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'cloudgate-dev-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const project = path.join(fixture, 'project');
  const scripts = path.join(project, 'scripts');
  mkdirSync(scripts, { recursive: true });
  copyFileSync(path.join(__dirname, 'dev-watch.js'), path.join(scripts, 'dev-watch.js'));
  writeFileSync(path.join(scripts, 'init-sqlite.js'), 'console.log(process.env.DATABASE_URL); process.exitCode = 7;');

  const env = { ...process.env, NODE_PATH: path.join(__dirname, '..', 'node_modules') };
  delete env.DATABASE_URL;
  delete env.NODE_OPTIONS;
  const run = expected => {
    const result = spawnSync(process.execPath, [path.join(scripts, 'dev-watch.js')], { encoding: 'utf8', env });
    assert.ifError(result.error);
    assert.equal(result.status, 7, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  };

  run('file:./data/data.db');
  writeFileSync(path.join(fixture, '.env'), 'DATABASE_URL=file:./parent.db\n');
  run('file:./parent.db');
  writeFileSync(path.join(project, '.env'), 'DATABASE_URL=file:./project.db\n');
  run('file:./project.db');
  env.DATABASE_URL = 'file:./shell.db';
  run('file:./shell.db');
});
