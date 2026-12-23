/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node test runner. */
const { strict: assert } = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('manual upgrade rejects a mismatched release checksum without Get-FileHash', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'CloudGate');
  mkdirSync(app);
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  writeFileSync(archive, 'deliberately invalid archive');
  writeFileSync(join(root, 'SHA256SUMS'), `${'0'.repeat(64)}  ${archive.split(/[\\/]/).at(-1)}\n`);
  const script = join(__dirname, 'manual-upgrade.ps1');
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    'function Get-FileHash { throw "Get-FileHash is unavailable" }; & $env:CLOUDGATE_TEST_SCRIPT -Archive $env:CLOUDGATE_TEST_ARCHIVE -InstallPath $env:CLOUDGATE_TEST_APP',
  ], { encoding: 'utf8', timeout: 30_000, env: {
    ...process.env, CLOUDGATE_TEST_SCRIPT: script, CLOUDGATE_TEST_ARCHIVE: archive, CLOUDGATE_TEST_APP: app,
  } });
  assert.equal(run.error, undefined);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /does not match SHA256SUMS/i);
  assert.deepEqual(readdirSync(app), []);
  assert.equal(readdirSync(root).some(name => name.startsWith('.cloudgate-manual-')), false);
});

test('manual upgrade passes quoted JavaScript to Node under Windows PowerShell', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-node-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'CloudGate');
  mkdirSync(app);
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  const contents = 'preflight-only archive';
  writeFileSync(archive, contents);
  const digest = createHash('sha256').update(contents).digest('hex');
  writeFileSync(join(root, 'SHA256SUMS'), `${digest}  ${archive.split(/[\\/]/).at(-1)}\n`);
  writeFileSync(join(root, 'pm2.cmd'), '@echo off\r\nexit /b 0\r\n');
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'manual-upgrade.ps1'),
    '-Archive', archive, '-InstallPath', app,
  ], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, PATH: `${root};${process.env.PATH}` } });
  assert.equal(run.error, undefined);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /installation is missing \.env/i);
  assert.doesNotMatch(run.stderr + run.stdout, /SyntaxError|Expression expected/);
  assert.deepEqual(readdirSync(app), []);
  assert.equal(readdirSync(root).some(name => name.startsWith('.cloudgate-manual-')), false);
});

test('manual upgrade identifies available PM2 ecosystem app names before staging', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-ecosystem-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'CloudGate');
  mkdirSync(join(app, 'scripts'), { recursive: true });
  mkdirSync(join(app, 'dist-server', 'server', 'backend', 'updates'), { recursive: true });
  mkdirSync(join(app, 'node_modules', 'dotenv'), { recursive: true });
  mkdirSync(join(app, 'data'), { recursive: true });
  writeFileSync(join(app, '.env'), '');
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'scripts', 'release-runtime.js'), '');
  writeFileSync(join(app, 'dist-server', 'server', 'backend', 'updates', 'update-worker.js'), '');
  writeFileSync(join(app, 'node_modules', 'dotenv', 'index.js'), 'exports.parse = () => ({});');
  writeFileSync(join(app, 'data', 'data.db'), 'untouched');
  const ecosystem = join(root, 'ecosystem.config.js');
  writeFileSync(ecosystem, `module.exports = { apps: [{ name: 'Zephra CloudGate', cwd: ${JSON.stringify(app)}, script: './scripts/release-runtime.js' }] };`);
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  const contents = 'preflight-only archive';
  writeFileSync(archive, contents);
  writeFileSync(join(root, 'SHA256SUMS'), `${createHash('sha256').update(contents).digest('hex')}  ${archive.split(/[\\/]/).at(-1)}\n`);
  writeFileSync(join(root, 'pm2.cmd'), '@echo off\r\nexit /b 0\r\n');
  const env = { ...process.env, PATH: `${root};${process.env.PATH}` };
  for (const name of ['DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST']) delete env[name];
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'manual-upgrade.ps1'),
    '-Archive', archive, '-InstallPath', app, '-EcosystemFile', ecosystem,
  ], { encoding: 'utf8', timeout: 30_000, env });
  assert.equal(run.error, undefined);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /Available names: Zephra CloudGate/);
  assert.match(run.stderr + run.stdout, /-ProcessName/);
  assert.equal(readdirSync(root).some(name => name.startsWith('.cloudgate-manual-')), false);
});

test('manual upgrade accepts an already stopped PM2 entry without validating an unused ecosystem file', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-stopped-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'CloudGate');
  mkdirSync(join(app, 'scripts'), { recursive: true });
  mkdirSync(join(app, 'dist-server', 'server', 'backend', 'updates'), { recursive: true });
  mkdirSync(join(app, 'node_modules', 'dotenv'), { recursive: true });
  mkdirSync(join(app, 'data'), { recursive: true });
  writeFileSync(join(app, '.env'), '');
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'scripts', 'release-runtime.js'), '');
  writeFileSync(join(app, 'dist-server', 'server', 'backend', 'updates', 'update-worker.js'), '');
  writeFileSync(join(app, 'node_modules', 'dotenv', 'index.js'), 'exports.parse = () => ({});');
  writeFileSync(join(app, 'data', 'data.db'), 'untouched');
  const ecosystem = join(root, 'unrelated.config.js');
  writeFileSync(ecosystem, "module.exports = { apps: [{ name: 'other-service' }] };");
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  const contents = 'preflight-only archive';
  writeFileSync(archive, contents);
  writeFileSync(join(root, 'SHA256SUMS'), `${createHash('sha256').update(contents).digest('hex')}  ${archive.split(/[\\/]/).at(-1)}\n`);
  // PM2 output can arrive with a UTF-8 BOM and Windows line endings.
  const canonicalApp = realpathSync(app);
  writeFileSync(join(root, 'jlist.json'), '\uFEFF' + JSON.stringify([
    { name: 'service-one', pid: 999, pm2_env: { status: 'online', pm_cwd: join(root, 'service-one') } },
    {
      name: 'cloudgate', pid: 0, pm2_env: {
        status: 'stopped', pm_cwd: canonicalApp, pm_exec_path: join(canonicalApp, 'scripts', 'release-runtime.js'), exec_mode: 'fork_mode',
        username: 'legacy', USERNAME: 'service-account',
      },
    },
    { name: 'service-two', pid: 998, pm2_env: { status: 'online', pm_cwd: join(root, 'service-two') } },
  ], null, 2).replace(/\n/g, '\r\n'));
  writeFileSync(join(root, 'pm2.cmd'), `@echo off\r\nif "%1"=="jlist" type "${join(root, 'jlist.json')}"\r\n`);
  const env = { ...process.env, PATH: `${root};${process.env.PATH}` };
  for (const name of ['DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST']) delete env[name];
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'manual-upgrade.ps1'),
    '-Archive', archive, '-InstallPath', canonicalApp, '-EcosystemFile', ecosystem,
  ], { encoding: 'utf8', timeout: 30_000, env });
  assert.equal(run.error, undefined);
  assert.notEqual(run.status, 0);
  assert.doesNotMatch(run.stderr + run.stdout, /Available names|no CloudGate entry|PM2 entry cloudgate does not point|working directory is not a valid Windows path/i);
  assert.equal(readdirSync(root).some(name => name.startsWith('.cloudgate-manual-stage-')), true);
});

test('manual upgrade identifies an invalid PM2 path without a generic GetFullPath exception', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-pm2-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'CloudGate');
  mkdirSync(join(app, 'scripts'), { recursive: true });
  mkdirSync(join(app, 'dist-server', 'server', 'backend', 'updates'), { recursive: true });
  mkdirSync(join(app, 'node_modules', 'dotenv'), { recursive: true });
  mkdirSync(join(app, 'data'), { recursive: true });
  writeFileSync(join(app, '.env'), '');
  writeFileSync(join(app, 'package.json'), '{}');
  writeFileSync(join(app, 'scripts', 'release-runtime.js'), '');
  writeFileSync(join(app, 'dist-server', 'server', 'backend', 'updates', 'update-worker.js'), '');
  writeFileSync(join(app, 'node_modules', 'dotenv', 'index.js'), 'exports.parse = () => ({});');
  writeFileSync(join(app, 'data', 'data.db'), 'untouched');
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  const contents = 'preflight-only archive';
  writeFileSync(archive, contents);
  writeFileSync(join(root, 'SHA256SUMS'), `${createHash('sha256').update(contents).digest('hex')}  ${archive.split(/[\\/]/).at(-1)}\n`);
  writeFileSync(join(root, 'jlist.json'), JSON.stringify([{
    name: 'cloudgate', pid: 0, pm2_env: {
      status: 'stopped', pm_cwd: 'file:invalid-path', pm_exec_path: join(app, 'scripts', 'release-runtime.js'), exec_mode: 'fork_mode',
    },
  }]));
  writeFileSync(join(root, 'pm2.cmd'), `@echo off\r\nif "%1"=="jlist" type "${join(root, 'jlist.json')}"\r\n`);
  const env = { ...process.env, PATH: `${root};${process.env.PATH}` };
  for (const name of ['DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST']) delete env[name];
  const run = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'manual-upgrade.ps1'),
    '-Archive', archive, '-InstallPath', app,
  ], { encoding: 'utf8', timeout: 30_000, env });
  assert.equal(run.error, undefined);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr + run.stdout, /PM2 CloudGate working directory is not a valid Windows path/);
  assert.equal(readdirSync(root).some(name => name.startsWith('.cloudgate-manual-')), false);
});

test('manual upgrade switches a copied database while preserving other PM2 services', { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'cloudgate-manual-switch-'));
  let child;
  let probe;
  t.after(() => {
    child?.kill();
    probe?.close();
    rmSync(root, { recursive: true, force: true });
  });
  const app = join(root, 'CloudGate');
  const payload = join(root, 'payload');
  const archive = join(root, 'zephra-cloudgate-v1.2.6-windows-amd64.zip');
  const checksumFile = join(root, 'SHA256SUMS');
  const commit = 'a'.repeat(40);
  const portHolder = createServer();
  await new Promise(resolve => portHolder.listen(0, '127.0.0.1', resolve));
  const port = portHolder.address().port;
  await new Promise(resolve => portHolder.close(resolve));

  for (const dir of [
    join(app, 'scripts'), join(app, 'dist-server', 'server', 'backend', 'updates'),
    join(app, 'node_modules', 'dotenv'), join(app, 'data', 'uploads'),
    join(payload, 'scripts'), join(payload, '.next'),
    join(payload, 'node_modules', 'prisma', 'build'), join(payload, 'node_modules', 'better-sqlite3'),
    join(payload, 'node_modules', 'dotenv'),
  ]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(app, '.env'), `DATABASE_URL=file:./data/data.db\nUPLOADS_DIR=./data/uploads\nHOST=127.0.0.1\nPORT=${port}\n`);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ version: '1.2.1' }));
  writeFileSync(join(app, 'scripts', 'release-runtime.js'), '');
  writeFileSync(join(app, 'dist-server', 'server', 'backend', 'updates', 'update-worker.js'),
    'exports.stateDirectory = root => require("node:path").join(require("node:path").dirname(root), ".no-update-state");');
  writeFileSync(join(app, 'node_modules', 'dotenv', 'index.js'),
    'exports.parse = b => Object.fromEntries(b.toString().split(/\\r?\\n/).filter(Boolean).map(s => { const i=s.indexOf("="); return [s.slice(0,i),s.slice(i+1)]; }));');
  writeFileSync(join(app, 'data', 'data.db'), 'original database');
  writeFileSync(join(app, 'data', 'uploads', 'logo.txt'), 'original upload');
  writeFileSync(join(payload, 'release.json'), JSON.stringify({ version: '1.2.6', tag: 'v1.2.6', platform: 'windows', arch: 'amd64', dirty: false, commit }));
  writeFileSync(join(payload, '.next', 'BUILD_ID'), `${commit}\n`);
  writeFileSync(join(payload, 'package.json'), JSON.stringify({ version: '1.2.6' }));
  writeFileSync(join(payload, 'scripts', 'release-runtime.js'), '');
  writeFileSync(join(payload, 'scripts', 'init-sqlite.js'),
    'const fs=require("node:fs");fs.appendFileSync("data/data.db", " + migrated");');
  writeFileSync(join(payload, 'node_modules', 'prisma', 'build', 'index.js'), 'process.exit(0);');
  writeFileSync(join(payload, 'node_modules', 'better-sqlite3', 'index.js'),
    'module.exports=class { prepare(){return {get(){return 1}}} pragma(){return "ok"} close(){} };');
  writeFileSync(join(payload, 'node_modules', 'dotenv', 'config.js'), 'module.exports={};');
  const zip = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:CLOUDGATE_TEST_PAYLOAD,$env:CLOUDGATE_TEST_ARCHIVE)'],
  { encoding: 'utf8', env: { ...process.env, CLOUDGATE_TEST_PAYLOAD: payload, CLOUDGATE_TEST_ARCHIVE: archive } });
  assert.equal(zip.status, 0, zip.stderr);
  writeFileSync(checksumFile, `${createHash('sha256').update(readFileSync(archive)).digest('hex')}  ${archive.split(/[\\/]/).at(-1)}\n`);
  writeFileSync(join(root, 'npm.cmd'), '@echo off\r\nexit /b 0\r\n');
  const canonicalApp = realpathSync(app);
  const oldEntry = { name: 'cloudgate', pid: 0, pm2_env: {
    status: 'stopped', pm_cwd: canonicalApp, pm_exec_path: join(canonicalApp, 'scripts', 'release-runtime.js'), exec_mode: 'fork_mode',
    username: 'legacy', USERNAME: 'service-account',
  } };
  const otherEntries = [
    { name: 'service-one', pid: 999, pm2_env: { status: 'online', pm_cwd: join(root, 'service-one') } },
    { name: 'service-two', pid: 998, pm2_env: { status: 'online', pm_cwd: join(root, 'service-two') } },
  ];
  writeFileSync(join(root, 'jlist.json'), JSON.stringify([otherEntries[0], oldEntry, otherEntries[1]]));
  writeFileSync(join(root, 'jlist-online.json'), JSON.stringify([
    otherEntries[0], { ...oldEntry, pid: process.pid, pm2_env: { ...oldEntry.pm2_env, status: 'online' } }, otherEntries[1],
  ]));
  writeFileSync(join(root, 'pm2.cmd'), [
    '@echo off',
    'if "%1"=="jlist" type "%CLOUDGATE_TEST_ROOT%\\jlist.json"',
    'if "%1"=="restart" copy /Y "%CLOUDGATE_TEST_ROOT%\\jlist-online.json" "%CLOUDGATE_TEST_ROOT%\\jlist.json" >nul & type nul > "%CLOUDGATE_TEST_ROOT%\\restarted.marker"',
    'if "%1"=="stop" type nul > "%CLOUDGATE_TEST_ROOT%\\unexpected-stop.marker"',
    'exit /b 0',
  ].join('\r\n'));
  const env = { ...process.env, PATH: `${root};${process.env.PATH}`, CLOUDGATE_TEST_ROOT: root };
  for (const name of ['DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST']) delete env[name];
  child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'manual-upgrade.ps1'),
    '-Archive', archive, '-InstallPath', canonicalApp], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  child.stdin.end('UPGRADE\n');
  const poll = setInterval(() => {
    if (!probe && existsSync(join(root, 'restarted.marker'))) {
      probe = createServer((_request, response) => { response.writeHead(200); response.end('ok'); });
      probe.listen(port, '127.0.0.1');
    }
  }, 25);
  const status = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  clearInterval(poll);
  assert.equal(status, 0, output);
  assert.equal(existsSync(join(root, 'unexpected-stop.marker')), false);
  assert.match(readFileSync(join(app, 'data', 'data.db'), 'utf8'), /original database \+ migrated/);
  assert.equal(readFileSync(join(app, 'data', 'uploads', 'logo.txt'), 'utf8'), 'original upload');
  const previous = readdirSync(root).find(name => name.startsWith('.cloudgate-manual-previous-'));
  assert.ok(previous);
  assert.equal(readFileSync(join(root, previous, 'data', 'data.db'), 'utf8'), 'original database');
  assert.equal(JSON.parse(readFileSync(join(root, 'jlist.json'), 'utf8'))[0].name, 'service-one');
});
