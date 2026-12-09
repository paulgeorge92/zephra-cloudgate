import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { PrismaService } from '../prisma.service';
import { SetupService } from '../setup/setup.service';
import type { AppUpdateJob, AppUpdateStatus } from '../shared/types';
import { logServerError, protectError, runWithJob } from '../shared/server-logging';
import {
  archiveFor, compareVersions, installedVersion, launchWorker, newPlan, protectDataPaths, readUpdateState,
  releasePlatform, releaseRepo, stableVersion, updateActive, verifyPm2,
} from './update-worker';

type Release = NonNullable<AppUpdateStatus['latestRelease']> & { assets: Set<string> };

export async function latestPublicRelease(): Promise<Release> {
  const response = await fetch(`https://api.github.com/repos/${releaseRepo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Zephra-CloudGate' },
    signal: AbortSignal.timeout(8_000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`GitHub release check returned HTTP ${response.status}.`);
  const { tag_name: tag, draft, prerelease, published_at: publishedAt, assets } = await response.json() as Record<string, unknown>;
  if (draft !== false || prerelease !== false || typeof tag !== 'string' || !tag.startsWith('v') || !stableVersion.test(tag.slice(1))) {
    throw new Error('GitHub did not return a stable release.');
  }
  return {
    version: tag.slice(1), url: `https://github.com/${releaseRepo}/releases/tag/${tag}`,
    publishedAt: typeof publishedAt === 'string' && Number.isFinite(Date.parse(publishedAt)) ? publishedAt : null,
    assets: new Set(Array.isArray(assets) ? assets.flatMap(asset => typeof asset?.name === 'string' ? [asset.name] : []) : []),
  };
}

@Injectable()
export class UpdatesService {
  private readonly root = realpathSync(process.cwd());
  private readonly running = installedVersion(this.root);
  private release?: { checked: number; value: Release | null };
  private checking?: Promise<Release | null>;
  private starting = false;

  constructor(private readonly prisma: PrismaService, private readonly setup: SetupService) {}

  private async discover(refresh: boolean) {
    const cached = this.release;
    const ttl = refresh ? 15_000 : cached?.value ? 15 * 60_000 : 60_000;
    if (cached && Date.now() - cached.checked < ttl) return cached.value;
    this.checking ??= latestPublicRelease().catch(error => {
      logServerError('UpdatesService.discover', error, { provider: 'GitHub', stage: 'check latest release' });
      return null;
    }).then(value => {
      this.release = { value, checked: Date.now() };
      return value;
    }).finally(() => { this.checking = undefined; });
    return this.checking;
  }

  private runtimePlan() {
    if (!releasePlatform || process.arch !== 'x64' || process.env.NODE_ENV !== 'production' || !this.running.packaged ||
        existsSync('/.dockerenv') || existsSync('/run/.containerenv')) return;
    const host = process.env.HOST || '0.0.0.0';
    const directAddress = host === '::' ? '::1' : host === '0.0.0.0' ? '127.0.0.1' : host;
    if (directAddress !== 'localhost' && !Object.values(networkInterfaces()).flat().some(adapter => adapter?.address === directAddress)) return;
    const address = directAddress.includes(':') ? `[${directAddress}]` : directAddress;
    const port = Number(process.env.PORT || process.env.FRONTEND_PORT || 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    const probe = new URL(`http://${address}:${port}/api/v1/updates/health`);
    const dbPath = realpathSync(this.prisma.databasePath);
    const uploads = resolve(this.root, process.env.UPLOADS_DIR || 'uploads');
    protectDataPaths(this.root, [dbPath, this.prisma.databasePath, uploads, ...(existsSync(uploads) ? [realpathSync(uploads)] : [])]);
    return newPlan(this.root, dbPath, probe.href);
  }

  private async eligibility(release: Release) {
    if (!release.assets.has(archiveFor(release.version)) || !release.assets.has('SHA256SUMS')) {
      return { reason: 'This release does not have a verified package for this platform.' };
    }
    try {
      const plan = this.runtimePlan();
      if (!plan) return { reason: 'In-app updates require a native Windows or Linux x64 release running as a single PM2 process. Use your normal deployment process here.' };
      await verifyPm2(plan);
      return { plan, reason: null };
    } catch (error) {
      logServerError('UpdatesService.eligibility', error, { stage: 'verify PM2 and runtime paths' });
      return { reason: 'Check the PM2 configuration and ensure the database and uploads are outside the release files.' };
    }
  }

  async status(refresh: boolean): Promise<AppUpdateStatus> {
    const state = readUpdateState(this.root);
    const job = state && this.publicJob(state);
    const running = state && updateActive(state.phase);
    const release = running ? this.release?.value ?? null : await this.discover(refresh);
    const { version: currentVersion } = this.running;
    const check = !release ? 'unavailable' : stableVersion.test(currentVersion) && compareVersions(release.version, currentVersion) > 0 ? 'available' : 'current';
    const result = release && check === 'available' && !running && state?.phase !== 'recovery_required'
      ? await this.eligibility(release) : null;
    return {
      currentVersion, check, eligible: Boolean(result?.plan), reason: result?.reason ?? null, job,
      latestRelease: release && { version: release.version, url: release.url, publishedAt: release.publishedAt },
    };
  }

  async start(input: unknown): Promise<AppUpdateJob> {
    if (typeof input !== 'string' || !stableVersion.test(input)) throw new BadRequestException('Choose a stable release version.');
    if (this.starting) throw new ConflictException('CloudGate is already starting an update.');
    this.starting = true;
    try {
      const state = readUpdateState(this.root);
      if (state && (updateActive(state.phase) || state.phase === 'recovery_required')) throw new ConflictException('Finish the current update before starting another.');
      const release = await this.discover(true);
      if (!release) throw new ServiceUnavailableException('CloudGate could not check the public releases. Try again later.');
      if (input !== release.version || !stableVersion.test(this.running.version) || compareVersions(input, this.running.version) <= 0) {
        throw new ConflictException('The available release changed. Refresh the version information.');
      }
      const { plan, reason } = await this.eligibility(release);
      if (!plan) throw new ConflictException(reason);
      const job: AppUpdateJob = { id: randomUUID(), from: this.running.version, to: input, phase: 'preparing', message: 'Downloading and verifying the release. CloudGate is still online.' };
      try {
        await launchWorker({ ...job, plan, moves: [], stopRequested: false, replacementStarted: false });
      } catch (error) {
        protectError(error, [plan.proof]);
        runWithJob('CloudGate update launch', () => logServerError('UpdatesService.start', error, { stage: 'start worker', httpStatus: 503 }), job.id);
        throw new ServiceUnavailableException('CloudGate could not confirm the update started. Refresh its status before retrying.', { cause: error });
      }
      return job;
    } finally {
      this.starting = false;
    }
  }

  async health(proof: string | undefined) {
    const state = readUpdateState(this.root);
    const expected = state?.plan.proof;
    const phase = state?.phase;
    if (!expected || typeof proof !== 'string' || proof.length !== expected.length ||
        !timingSafeEqual(Buffer.from(proof, 'utf16le'), Buffer.from(expected, 'utf16le')) ||
        (phase !== 'verifying' && phase !== 'rolling_back')) throw new NotFoundException();
    const expectedVersion = phase === 'verifying' ? state.to : state.from;
    const setup = await this.setup.getSetupStatus();
    if (this.running.version !== expectedVersion || !setup.setupComplete || !setup.adminExists) {
      throw new ServiceUnavailableException('CloudGate is still starting.');
    }
    return { version: this.running.version };
  }

  private publicJob({ id, from, to, phase, message }: AppUpdateJob): AppUpdateJob {
    return { id, from, to, phase, message };
  }
}
