/* eslint-disable @typescript-eslint/no-require-imports -- Standalone release smoke test. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');

const root = path.resolve(__dirname, '..');
const archive = path.resolve(process.argv[2] || '');
const version = require('../package.json').version;
const tag = 'v' + version;
const windows = process.platform === 'win32';
const temporary = fs.mkdtempSync(path.join(tmpdir(), 'cloudgate-release-test-'));
const commands = path.join(temporary, 'commands');
const target = path.join(temporary, windows ? 'CloudGate' : 'installed CloudGate');
const shell = windows ? 'powershell.exe' : 'bash';
const windowsFixture = String.raw`
param([string] $Installer, [string] $Tag)

function Invoke-WebRequest {
  param([string] $Uri, [string] $OutFile, [switch] $UseBasicParsing)
  $Version = $env:CLOUDGATE_SMOKE_TAG
  $Archive = $env:CLOUDGATE_SMOKE_ARCHIVE
  $Name = [IO.Path]::GetFileName($Archive)
  $Base = 'https://github.com/paulgeorge92/zephra-cloudgate/releases'
  $ChecksumRoute = if ($env:CLOUDGATE_SMOKE_TAMPER) { "download/$Version" } else { 'latest/download' }
  switch -CaseSensitive ($Uri) {
    "$Base/$ChecksumRoute/SHA256SUMS" {
      if ($env:CLOUDGATE_SMOKE_TAMPER) {
        Set-Content -LiteralPath $OutFile -Value (('0' * 64) + "  $Name") -Encoding ascii
      } else {
        Copy-Item -LiteralPath "$Archive.sha256" -Destination $OutFile
      }
    }
    "$Base/download/$Version/$Name" {
      Copy-Item -LiteralPath $Archive -Destination $OutFile
    }
    default { throw "Unexpected release URL $Uri" }
  }
}

$InstallerText = [IO.File]::ReadAllText($Installer)
if ($Tag) {
  & ([scriptblock]::Create($InstallerText)) -Tag $Tag -Destination './CloudGate'
} else {
  $InstallerText | Invoke-Expression
}
`;
const linuxFixture = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2, 4), ['release','download']);
const destination = process.argv[process.argv.indexOf('--dir') + 1];
const archive = process.env.CLOUDGATE_SMOKE_ARCHIVE;
fs.copyFileSync(archive, path.join(destination, path.basename(archive)));
const sums = process.env.CLOUDGATE_SMOKE_TAMPER ? '0'.repeat(64) + '  ' + path.basename(archive) + '\\n' : fs.readFileSync(archive + '.sha256');
fs.writeFileSync(path.join(destination, 'SHA256SUMS'), sums);
`;

function install(tamper, quiet) {
  const env = {
    ...process.env,
    CLOUDGATE_SMOKE_ARCHIVE: archive,
    CLOUDGATE_SMOKE_TAG: tag,
  };
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(commands, 'windows-installer.ps1'), path.join(root, 'scripts', 'install.ps1')]
    : ['scripts/install.sh', target, tag];
  if (!windows) env.PATH = commands + path.delimiter + process.env.PATH;
  if (tamper) env.CLOUDGATE_SMOKE_TAMPER = '1';
  if (windows && tamper) args.push('-Tag', tag);
  const result = spawnSync(shell, args, {
    cwd: windows ? temporary : root, stdio: quiet ? 'pipe' : 'inherit', env, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return result;
}

async function smoke() {
  assert.ok(fs.statSync(archive).isFile());
  fs.mkdirSync(commands);
  fs.writeFileSync(path.join(commands, windows ? 'windows-installer.ps1' : 'gh'),
    windows ? windowsFixture : linuxFixture, { mode: 0o755 });

  const tampered = install(true, true);
  assert.notEqual(tampered.status, 0, 'Installer must reject a corrupt download.');
  assert.match(tampered.stderr, /release archive checksum does not match/i);
  assert.equal(fs.existsSync(target), false, 'A failed install must leave no destination.');
  assert.equal(install(false, false).status, 0);
  const config = path.join(target, '.env');
  const before = fs.readFileSync(config);
  const existing = install(false, true);
  assert.notEqual(existing.status, 0, 'Installer must preserve an existing installation.');
  assert.match(existing.stderr, /choose a new installation directory/i);
  assert.deepEqual(fs.readFileSync(config), before);
  assert.match(before.toString(), /^ENCRYPTION_KEY=[a-f0-9]{32}$/m);
  assert.match(before.toString(), /^JWT_SECRET=[a-f0-9]{64}$/m);
  assert.ok(fs.statSync(path.join(target, 'data', 'data.db')).size > 0);

  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['scripts/release-runtime.js', 'start'], {
    cwd: target, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATABASE_URL: 'file:./data/data.db', UPLOADS_DIR: './data/uploads' },
  });
  let output = '';
  let diagnostics = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; diagnostics += chunk; });
  const closed = once(child, 'close');
  try {
    const base = 'http://127.0.0.1:' + port;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      const response = await fetch(base + '/api/v1/setup/status', { signal: AbortSignal.timeout(2_000) }).catch(() => null);
      if (response?.ok) {
        const body = await response.json();
        assert.deepEqual(body.result, { setupComplete: false, adminExists: false });
        const page = await fetch(base + '/', { signal: AbortSignal.timeout(15_000) });
        assert.equal(page.status, 200);
        assert.match(await page.text(), /CloudGate/i);
        const missing = await fetch(base + '/api/v1/logging-smoke/missing?token=private-fixture-query');
        assert.equal(missing.status, 404);
        const requestId = missing.headers.get('x-request-id');
        assert.match(requestId ?? '', /^[0-9a-f-]{36}$/);
        await missing.arrayBuffer();
        let event;
        const loggingDeadline = Date.now() + 3_000;
        while (!event && Date.now() < loggingDeadline) {
          const line = diagnostics.split(/\r?\n/).find(item => item.includes('"requestId":"' + requestId + '"'));
          if (line) event = JSON.parse(line);
          else await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.equal(event?.event, 'server_error');
        assert.equal(event.httpStatus, 404);
        assert.match(event.error.stack, /NotFoundException/);
        assert.doesNotMatch(diagnostics, /private-fixture-query/);
        const worker = spawnSync(process.execPath, ['dist-server/server/backend/updates/update-worker.js', target, 'invalid'],
          { cwd: target, encoding: 'utf8', windowsHide: true });
        assert.ifError(worker.error);
        assert.equal(worker.status, 1);
        const failure = JSON.parse(worker.stderr.trim());
        assert.equal(failure.action, 'UpdateWorker.main');
        assert.match(failure.error.stack, /Expected a CloudGate installation and update job ID/);
        console.log('Verified installer checksum, fresh SQLite initialization, existing-install protection, packaged startup, and server diagnostics.');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
  throw new Error('The packaged application failed its startup smoke test (' + (child.exitCode ?? child.signalCode) + ').\n' + output);
}

smoke().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => fs.rmSync(temporary, { recursive: true, force: true }));
