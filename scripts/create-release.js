/* eslint-disable @typescript-eslint/no-require-imports -- Standalone release command. */
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const lock = require('../package-lock.json');
const tag = 'v' + pkg.version;
const platform = { win32: 'windows', linux: 'linux' }[process.platform];
if (!platform || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 22) {
  throw new Error('Build releases on Windows or Linux x64 with Node.js 22 or later.');
}
if (!/^v\d+\.\d+\.\d+$/.test(tag) || lock.version !== pkg.version || lock.packages?.['']?.version !== pkg.version) {
  throw new Error('The package and lockfile must agree on a stable semantic version.');
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain');
if (process.env.CLOUDGATE_RELEASE_TAG && (process.env.CLOUDGATE_RELEASE_TAG !== tag ||
    git('rev-parse', 'refs/tags/' + tag + '^{commit}') !== commit || dirty)) {
  throw new Error('Publishing requires a clean checkout of the tag matching package.json.');
}
const epoch = git('show', '-s', '--format=%ct', commit);
const destination = path.resolve(process.argv[2] || path.join(root, 'out', 'release'));
const label = 'zephra-cloudgate-' + tag + '-' + platform + '-amd64';
const filename = label + (platform === 'windows' ? '.zip' : '.tar.gz');
const archive = path.join(destination, filename);
const work = fs.mkdtempSync(path.join(tmpdir(), 'cloudgate-package-'));
const payload = path.join(work, 'payload');
const compiled = path.join(work, 'dist-server');

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed.');
}

try {
  if (fs.existsSync(archive)) throw new Error('Choose a new output directory or remove the prior archive first.');
  run(process.execPath, ['scripts/check-release-files.js']);
  if (!process.env.npm_execpath) throw new Error('Run this command using npm run release.');
  run(process.execPath, [process.env.npm_execpath, 'run', 'build', '--', '--outDir', compiled, '--incremental', 'false'],
    { ...process.env, NEXT_TELEMETRY_DISABLED: '1', CLOUDGATE_BUILD_ID: commit });

  const trackedAssets = git('ls-files', '-z', '--', 'prisma', 'public').split('\0').filter(Boolean);
  const entries = ['package.json', 'package-lock.json', 'prisma.config.ts', '.env.example', ...trackedAssets,
    'scripts/init-sqlite.js', 'scripts/release-runtime.js', 'scripts/start.sh', 'scripts/start.ps1', 'scripts/manual-upgrade.ps1'];
  for (const entry of entries) fs.cpSync(path.join(root, entry), path.join(payload, entry));
  fs.cpSync(compiled, path.join(payload, 'dist-server'), { recursive: true });

  const nextDir = path.join(root, '.next');
  for (const entry of fs.readdirSync(nextDir, { withFileTypes: true })) {
    if (!['server', 'static', 'BUILD_ID', 'package.json'].includes(entry.name) &&
        !/(?:manifest|server-files)\.(?:json|js)$/.test(entry.name)) continue;
    fs.cpSync(path.join(nextDir, entry.name), path.join(payload, '.next', entry.name), { recursive: true });
  }
  if (fs.readFileSync(path.join(payload, '.next', 'BUILD_ID'), 'utf8').trim() !== commit) {
    throw new Error('The Next build does not match the requested source revision.');
  }
  fs.writeFileSync(path.join(payload, 'release.json'),
    JSON.stringify({ version: pkg.version, tag, commit, dirty: Boolean(dirty), platform, arch: 'amd64', node: process.version }, null, 2) + '\n');
  fs.mkdirSync(destination, { recursive: true });
  const staged = path.join(work, filename);
  run(platform === 'linux' ? 'python3' : 'python', ['scripts/release-archive.py', payload, staged, epoch]);
  fs.copyFileSync(staged, archive, fs.constants.COPYFILE_EXCL);
  const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  fs.writeFileSync(archive + '.sha256', digest + '  ' + filename + '\n');
  console.log('Created ' + archive);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
