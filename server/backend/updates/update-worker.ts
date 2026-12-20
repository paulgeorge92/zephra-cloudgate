import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { AppUpdateJob, AppUpdatePhase } from '../shared/types';
import { installFatalServerLogging, logServerError, protectError, runWithJob } from '../shared/server-logging';

const exec = promisify(execFile);
export const releaseRepo = 'paulgeorge92/zephra-cloudgate';
export const stableVersion = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
export const releasePlatform = process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : null;
const sidecars = ['-wal', '-shm', '-journal'];
const appEntryPoints = ['scripts/release-runtime.js', 'dist-server/server/index.js'];
const releasePaths = [
  '.next', 'dist-server', 'node_modules', 'prisma', 'public', 'package.json', 'package-lock.json', 'prisma.config.ts',
  '.env.example', 'release.json', 'scripts/init-sqlite.js', 'scripts/release-runtime.js', 'scripts/start.sh', 'scripts/start.ps1',
];

export type UpdatePlan = {
  root: string;
  database: string;
  probeUrl: string;
  pm2: string;
  npm: string;
  pm2Home: string;
  pmId: number;
  pid: number;
  proof: string;
};

export type UpdateState = AppUpdateJob & {
  plan: UpdatePlan;
  moves: { from: string; to: string }[];
  stopRequested: boolean;
  replacementStarted: boolean;
};

type Pm2Process = { pm_id?: number; pid?: number; name?: string; pm2_env?: {
  status?: string; exec_mode?: string; watch?: unknown; pm_cwd?: string; pm_exec_path?: string;
} };

export function archiveFor(version: string) {
  return `zephra-cloudgate-v${version}-${releasePlatform}-amd64.${releasePlatform === 'windows' ? 'zip' : 'tar.gz'}`;
}

export function compareVersions(left: string, right: string) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function installedVersion(root: string) {
  const pkg = readJson(join(root, 'package.json')) as { version?: string };
  const version = pkg.version || 'unknown';
  try {
    const manifest = readJson(join(root, 'release.json')) as Record<string, unknown>;
    const packaged = stableVersion.test(version) && manifest.version === version && manifest.tag === `v${version}` &&
      manifest.platform === releasePlatform && manifest.arch === 'amd64' && manifest.dirty === false &&
      typeof manifest.commit === 'string' && /^[a-f0-9]{40}$/.test(manifest.commit) &&
      readFileSync(join(root, '.next', 'BUILD_ID'), 'utf8').trim() === manifest.commit;
    return { version, packaged };
  } catch {
    return { version, packaged: false };
  }
}

export function stateDirectory(root: string) {
  const key = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex').slice(0, 16);
  return join(dirname(root), `.cloudgate-update-${key}`);
}

export function readUpdateState(root: string): UpdateState | null {
  try {
    return readJson(join(stateDirectory(root), 'state.json')) as UpdateState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('CloudGate could not read the update state. Inspect the update directory before retrying.', { cause: error });
  }
}

export function updateActive(phase: AppUpdatePhase) {
  return phase !== 'completed' && phase !== 'failed' && phase !== 'recovery_required';
}

export function updateMaintenance(root = realpathSync(process.cwd())) {
  const phase = readUpdateState(root)?.phase;
  return phase !== undefined && phase !== 'preparing' && phase !== 'completed' && phase !== 'failed';
}

export function pm2Maintenance() {
  return Boolean(process.env.pm_id) && updateMaintenance();
}

export async function saveUpdateState(state: UpdateState) {
  const dir = stateDirectory(state.plan.root);
  const temp = join(dir, `state-${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
  await move(temp, join(dir, 'state.json'));
}

export function locateCli(name: 'npm' | 'pm2') {
  const relativeCli = name === 'npm' ? join('npm', 'bin', 'npm-cli.js') : join('pm2', 'bin', 'pm2');
  const dirs = [dirname(process.execPath), ...(process.env.PATH || '').split(delimiter).filter(isAbsolute)];
  for (const dir of dirs) {
    const candidates = [join(dir, 'node_modules', relativeCli), join(dir, '..', 'lib', 'node_modules', relativeCli)];
    if (process.platform !== 'win32') candidates.unshift(join(dir, name));
    for (const candidate of candidates) {
      try {
        const file = realpathSync(candidate);
        if (name === 'npm' ? file.endsWith(`${sep}npm-cli.js`) : file.endsWith(join('pm2', 'bin', 'pm2'))) return file;
      } catch { /* Try the next installed location. */ }
    }
  }
}

async function command(file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}) {
  const result = await exec(file, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 30_000, env: systemEnv(), ...options });
  return result.stdout;
}

function systemEnv(): NodeJS.ProcessEnv {
  const names = /^(path|pathext|home|userprofile|username|systemroot|systemdrive|windir|comspec|appdata|localappdata|programdata|programfiles(\(x86\))?|temp|tmp|tmpdir|homedrive|homepath|lang|lc_all|shell)$/i;
  return { NODE_ENV: 'production', ...Object.fromEntries(Object.entries(process.env).filter(([key]) => names.test(key))) };
}

async function pm2(plan: Pick<UpdatePlan, 'pm2' | 'pm2Home'>, args: string[]) {
  return command(process.execPath, [plan.pm2, ...args], { env: { ...systemEnv(), PM2_HOME: plan.pm2Home } });
}

async function processes(plan: Pick<UpdatePlan, 'pm2' | 'pm2Home'>) {
  return JSON.parse(await pm2(plan, ['jlist'])) as Pm2Process[];
}

function samePath(left: string, right: string) {
  return relative(resolve(left), resolve(right)) === '';
}

function findApp(entries: Pm2Process[], plan: Pick<UpdatePlan, 'root' | 'pmId'>) {
  const entry = entries.find(app => app.pm_id === plan.pmId);
  const meta = entry?.pm2_env;
  if (!entry || !meta?.pm_cwd || !meta.pm_exec_path || !samePath(meta.pm_cwd, plan.root) ||
      !appEntryPoints.some(file => samePath(meta.pm_exec_path!, join(plan.root, file))) ||
      meta.exec_mode !== 'fork_mode' || meta.watch || entries.some(other => other !== entry && other.name === entry.name)) {
    throw new Error('Register CloudGate as a single PM2 fork with watch disabled and a direct CloudGate Node entry point.');
  }
  return entry;
}

export async function verifyPm2(plan: Pick<UpdatePlan, 'root' | 'pm2' | 'pm2Home' | 'pmId' | 'pid'>) {
  const processEntry = findApp(await processes(plan), plan);
  if (processEntry.pid !== plan.pid || processEntry.pm2_env?.status !== 'online') {
    throw new Error('PM2 could not identify this running CloudGate process.');
  }
}

export function protectDataPaths(root: string, paths: string[]) {
  for (const path of paths) {
    for (const entry of releasePaths) {
      const relativePath = relative(join(root, entry), path);
      if (relativePath === '' || (!relativePath.startsWith(`..${sep}`) && relativePath !== '..' && !isAbsolute(relativePath))) {
        throw new Error('The database or uploads are inside a directory replaced by the release. Move that data to a persistent location first.');
      }
    }
  }
}

export function newPlan(root: string, database: string, probeUrl: string): UpdatePlan | undefined {
  const pmId = process.env.pm_id;
  if (!pmId || !/^\d{1,8}$/.test(pmId)) return;
  const pm2 = locateCli('pm2');
  const npm = locateCli('npm');
  if (!pm2 || !npm) return;
  return { root, database, probeUrl, pm2, npm, pm2Home: process.env.PM2_HOME || join(homedir(), '.pm2'),
    pmId: Number(pmId), pid: process.pid, proof: randomUUID() + randomUUID() };
}

function jobDirectory(state: UpdateState) {
  return join(stateDirectory(state.plan.root), state.id);
}

function workerName(state: UpdateState) {
  return `cloudgate-update-${state.id}`;
}

export async function launchWorker(state: UpdateState) {
  const folder = jobDirectory(state);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const script = await prepareWorkerEntry(folder);
  await saveUpdateState(state);
  try {
    await pm2(state.plan, ['start', script, '--name', workerName(state), '--cwd', folder, '--interpreter', process.execPath, '--no-autorestart', '--', state.plan.root, state.id]);
  } catch (error) {
    const entries = await processes(state.plan).catch(() => null);
    if (entries && !entries.some(entry => entry.name === workerName(state))) {
      await checkpoint(state, 'failed', 'PM2 could not start the update. The running installation is intact.');
    }
    throw error;
  }
}

// Keep the worker's compiled relative imports available after the installation is replaced.
export async function prepareWorkerEntry(folder: string, source = __filename, logger = require.resolve('../shared/server-logging')) {
  const script = join(folder, 'server', 'backend', 'updates', 'worker.cjs');
  const loggingModule = join(folder, 'server', 'backend', 'shared', 'server-logging.js');
  await mkdir(dirname(script), { recursive: true, mode: 0o700 });
  await mkdir(dirname(loggingModule), { recursive: true, mode: 0o700 });
  await writeFile(loggingModule, await readFile(logger), { flag: 'wx', mode: 0o600 });
  await writeFile(script, await readFile(source), { flag: 'wx', mode: 0o600 });
  return script;
}

function trustedReleaseUrl(url: URL) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname);
}

async function download(version: string, name: string, file: string, limit: number) {
  let url = new URL(`https://github.com/${releaseRepo}/releases/download/v${version}/${name}`);
  const signal = AbortSignal.timeout(180_000);
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (!trustedReleaseUrl(url)) throw new Error('GitHub redirected the download outside its release hosts.');
    const response = await fetch(url, { redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) break;
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) break;
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > limit) return callback(new Error('The release download exceeded its size limit.'));
      hash.update(chunk);
      callback(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    return hash.digest('hex');
  }
  throw new Error('GitHub did not provide a usable release download.');
}

export function validateArchiveEntries(names: string, descriptions: string) {
  const entries = names.replace(/\r?\n$/, '').split('\n').map(line => line.replace(/\r$/, ''));
  const seen = new Set<string>();
  if (!entries.length || entries.length > 10_000 || descriptions.trimEnd().split('\n').length !== entries.length) throw new Error('Unrecognized release archive.');
  for (const name of entries) {
    const clean = name.replace(/\/$/, '');
    const key = clean.toLowerCase();
    if (!clean || /[\\:\x00-\x1f]/.test(clean) || seen.has(key) || clean.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
        !releasePaths.some(item => item !== 'node_modules' && (clean === item || clean.startsWith(`${item}/`) || item.startsWith(`${clean}/`)))) {
      throw new Error('The archive contains a path outside the release layout.');
    }
    seen.add(key);
  }
  if (descriptions.trimEnd().split('\n').some(line => !/^[-d]/.test(line))) throw new Error('The archive contains links or special files.');
}

async function prepare(state: UpdateState, stage: string) {
  const folder = jobDirectory(state);
  const name = archiveFor(state.to);
  const checksumFile = join(folder, 'SHA256SUMS');
  const archive = join(folder, name);
  await download(state.to, 'SHA256SUMS', checksumFile, 64 * 1024);
  const matches = (await readFile(checksumFile, 'ascii')).split(/\r?\n/).map(line => /^(?<hash>[a-f0-9]{64})[ \t]+\*?(?<name>\S+)$/i.exec(line)?.groups)
    .filter(entry => entry?.name === name);
  if (matches.length !== 1 || await download(state.to, name, archive, 128 * 1024 * 1024) !== matches[0]?.hash.toLowerCase()) {
    throw new Error('The downloaded archive did not match the release checksum.');
  }
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
  validateArchiveEntries(await command(tar, ['-tf', archive]), await command(tar, ['-tvf', archive]));
  await mkdir(stage, { mode: 0o700 });
  await command(tar, ['-xf', archive, '-C', stage, '--no-same-owner', '--no-same-permissions']);
  const build = installedVersion(stage);
  const lock = readJson(join(stage, 'package-lock.json')) as { version?: string; packages?: Record<string, { version?: string }> };
  if (!build.packaged || build.version !== state.to || lock.version !== state.to || lock.packages?.['']?.version !== state.to) {
    throw new Error('The release manifest or dependency lockfile did not match the requested version.');
  }
  for (const path of [...appEntryPoints, 'scripts/init-sqlite.js', 'prisma/schema.prisma', 'dist-server/server/backend/updates/updates.controller.js']) {
    if (!(await stat(join(stage, path))).isFile()) throw new Error('The release is missing files required to start CloudGate.');
  }
  await command(process.execPath, [state.plan.npm, 'ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: stage, timeout: 8 * 60_000 });
  await command(process.execPath, ['node_modules/prisma/build/index.js', 'generate', '--schema', 'prisma/schema.prisma'],
    { cwd: stage, timeout: 120_000, env: { ...systemEnv(), DATABASE_URL: 'file:./unused.db' } });
}

async function move(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
      await delay(150);
    }
  }
}

async function checkpoint(state: UpdateState, phase: AppUpdatePhase, message: string) {
  state.phase = phase;
  state.message = message;
  await saveUpdateState(state);
}

async function recordMove(state: UpdateState, from: string, to: string) {
  state.moves.push({ from, to });
  await saveUpdateState(state);
  await move(from, to);
}

async function stopApp(plan: UpdatePlan) {
  const app = findApp(await processes(plan), plan);
  if (app.pm2_env?.status !== 'stopped') await pm2(plan, ['stop', String(plan.pmId)]);
  const stopped = findApp(await processes(plan), plan);
  if (stopped.pid || stopped.pm2_env?.status !== 'stopped') throw new Error('PM2 did not confirm CloudGate stopped.');
}

async function startAndCheck(state: UpdateState, version: string) {
  const plan = state.plan;
  await pm2(plan, ['restart', String(plan.pmId)]);
  let lastError: unknown;
  for (let attempt = 0; attempt < 75; attempt++) {
    try {
      const response = await fetch(plan.probeUrl, { headers: { 'x-cloudgate-update-proof': plan.proof }, signal: AbortSignal.timeout(1_500), redirect: 'error' });
      if (response.ok && (await response.json() as { result?: { version?: string } }).result?.version === version) return;
      lastError = new Error(`Health verification returned HTTP ${response.status} without confirming the requested version.`);
    } catch (error) {
      lastError = protectError(error, [plan.proof]);
    }
    await delay(750);
  }
  throw new Error('CloudGate did not pass its startup check.', { cause: lastError });
}

type Sqlite = { backup(file: string): Promise<unknown>; close(): void; pragma(sql: string, options?: { simple: boolean }): unknown };

async function migrateCopy(state: UpdateState, stage: string, candidate: string) {
  const Database = createRequire(join(stage, 'package.json'))('better-sqlite3') as new (path: string, options?: { fileMustExist: boolean }) => Sqlite;
  const source = new Database(state.plan.database, { fileMustExist: true });
  try { await source.backup(candidate); } finally { source.close(); }
  await command(process.execPath, ['scripts/init-sqlite.js'], { cwd: stage, timeout: 180_000, env: { ...systemEnv(), DATABASE_URL: `file:${candidate}` } });
  const migrated = new Database(candidate, { fileMustExist: true });
  try {
    if (migrated.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('The migrated SQLite database did not pass its integrity check.');
  } finally { migrated.close(); }
}

function databaseWork(state: UpdateState) {
  return join(dirname(state.plan.database), `.cloudgate-db-${state.id}`);
}

async function rollback(state: UpdateState) {
  await checkpoint(state, 'rolling_back', 'Restoring the previous version and database.');
  const { plan } = state;
  await stopApp(plan);
  if (state.replacementStarted) {
    for (const suffix of sidecars) {
      const current = plan.database + suffix;
      if (existsSync(current)) await move(current, join(databaseWork(state), 'failed.db' + suffix));
    }
    state.replacementStarted = false;
    await saveUpdateState(state);
  }
  while (state.moves.length) {
    const { from, to } = state.moves[state.moves.length - 1];
    if (existsSync(to) && !existsSync(from)) await move(to, from);
    else if (existsSync(to) || !existsSync(from)) throw new Error('A file changed while CloudGate restored the previous installation.');
    state.moves.pop();
    await saveUpdateState(state);
  }
  await startAndCheck(state, state.from);
  await checkpoint(state, 'failed', 'The update failed. CloudGate restored the previous version and database.');
}

async function runUpdate(state: UpdateState) {
  const { plan } = state;
  const folder = jobDirectory(state);
  const stage = join(folder, 'stage');
  const previous = join(folder, 'previous');
  const database = databaseWork(state);
  const candidate = join(database, 'updated.db');
  try {
    await verifyPm2(plan);
    await prepare(state, stage);
    if (!(await lstat(plan.database)).isFile()) throw new Error('The SQLite database must be a regular file.');
    await mkdir(database, { mode: 0o700 });
    await mkdir(previous, { mode: 0o700 });
    await verifyPm2(plan);
    state.stopRequested = true;
    await checkpoint(state, 'stopping', 'Stopping the CloudGate PM2 process.');
    await stopApp(plan);
    await checkpoint(state, 'migrating', 'Backing up SQLite and migrating a copy.');
    await migrateCopy(state, stage, candidate);
    await checkpoint(state, 'switching', 'Installing the verified release and migrated database.');
    for (const suffix of ['', ...sidecars]) {
      const file = plan.database + suffix;
      if (existsSync(file)) await recordMove(state, file, join(database, 'previous.db' + suffix));
    }
    await recordMove(state, candidate, plan.database);
    for (const item of releasePaths) {
      const target = join(plan.root, item);
      const incoming = join(stage, item);
    if (!existsSync(incoming) && !existsSync(target)) continue;
      if (existsSync(target)) {
        const backup = join(previous, item);
        await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
        await recordMove(state, target, backup);
      }
      if (existsSync(incoming)) {
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await recordMove(state, incoming, target);
      }
    }
    state.replacementStarted = true;
    await checkpoint(state, 'verifying', 'Restarting CloudGate and checking the new version.');
    await startAndCheck(state, state.to);
    await checkpoint(state, 'completed', `CloudGate is running version ${state.to}.`);
  } catch (error) {
    logServerError('UpdateWorker.runUpdate', protectError(error, [plan.proof]), { stage: state.phase });
    if (state.stopRequested) {
      try { await rollback(state); } catch (recoveryError) {
        logServerError('UpdateWorker.rollback', protectError(recoveryError, [plan.proof]), { stage: state.phase });
        await checkpoint(state, 'recovery_required', 'Automatic recovery could not finish. See the update log and retained backup before restarting CloudGate.');
      }
    } else {
      await checkpoint(state, 'failed', 'CloudGate could not prepare the update. The running installation is intact. See the update log for details.');
    }
  }
}

async function main() {
  const [root, id, mode] = process.argv.slice(2);
  if (!root || !isAbsolute(root) || !/^[0-9a-f-]{36}$/.test(id || '')) throw new Error('Expected a CloudGate installation and update job ID.');
  const state = readUpdateState(root);
  if (!state || state.id !== id || state.plan.root !== root) throw new Error('The CloudGate update job did not match.');
  await runWithJob(mode === 'recover' ? 'CloudGate update recovery' : 'CloudGate update', async () => {
    try {
      await runWorker(state, mode);
    } catch (error) {
      logServerError('UpdateWorker.runWorker', protectError(error, [state.plan.proof]), { stage: state.phase });
      process.exitCode = 1;
    }
  }, id);
}

async function runWorker(state: UpdateState, mode?: string) {
  if (mode === 'recover') {
    if (state.phase === 'completed' || state.phase === 'failed') return;
    const running = (await processes(state.plan)).some(app => app.name === workerName(state) && app.pid);
    if (running) throw new Error('The update worker is still running. Wait for it to finish before recovering.');
    if (state.stopRequested) {
      try { await rollback(state); } catch (error) {
        await checkpoint(state, 'recovery_required', 'Recovery is incomplete. See the update log and retained backup.');
        throw error;
      }
    } else {
      await checkpoint(state, 'failed', 'The update was interrupted during preparation. The running installation is intact.');
    }
  } else if (!mode && state.phase === 'preparing') {
    await runUpdate(state);
  }
}

if (require.main === module) {
  installFatalServerLogging('UpdateWorker.runtime');
  main().catch(error => { logServerError('UpdateWorker.main', error); process.exitCode = 1; });
}
