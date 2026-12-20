/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node release command. */
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const shaPattern = /^[0-9a-f]{40}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const runFields = 'databaseId,headSha,headBranch,event,status,conclusion,createdAt,url';
const pollMs = 15_000;
const runTimeoutMs = 60 * 60_000;

function command(name, args, cwd) {
  try {
    const executable = name === 'npm' ? process.execPath : name;
    const commandArgs = name === 'npm' ? [process.env.npm_execpath || '', ...args] : args;
    if (name === 'npm' && !process.env.npm_execpath) throw new Error('Run this command through npm run release:git.');
    return execFileSync(executable, commandArgs, {
      cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 5 * 1024 * 1024,
      windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (error) {
    if (name === 'npm' && !process.env.npm_execpath) throw error;
    const detail = String(error.stderr || '').trim().slice(0, 1200);
    throw new Error(`${name} ${args.join(' ')} failed${detail ? ': ' + detail : '.'}`, { cause: error });
  }
}

function repository(remote) {
  const value = remote.trim();
  const https = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(value);
  const ssh = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(value);
  const match = https || ssh;
  if (!match) throw new Error('The origin remote must be a GitHub repository URL without embedded credentials.');
  return `${match[1]}/${match[2]}`;
}

function versions(cwd) {
  const packageVersion = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')).version;
  const lock = JSON.parse(readFileSync(path.join(cwd, 'package-lock.json'), 'utf8'));
  if (!versionPattern.test(packageVersion) || lock.version !== packageVersion || lock.packages?.['']?.version !== packageVersion) {
    throw new Error('package.json and package-lock.json must contain the same stable X.Y.Z version.');
  }
  return packageVersion;
}

function nextVersion(current, bump) {
  if (!['major', 'minor', 'patch'].includes(bump)) {
    throw new Error('Usage: npm run release:git -- major|minor|patch');
  }
  if (!versionPattern.test(current)) throw new Error('The current package version must be stable X.Y.Z.');
  const [major, minor, patch] = current.split('.').map(Number);
  const parts = bump === 'major' ? [major + 1, 0, 0] : bump === 'minor' ? [major, minor + 1, 0] : [major, minor, patch + 1];
  if (!parts.every(Number.isSafeInteger)) throw new Error('The next version exceeds safe integer limits.');
  return parts.join('.');
}

function parseJson(value, label) {
  try { return JSON.parse(value); } catch { throw new Error(`${label} returned invalid JSON.`); }
}

function remoteRef(run, ref) {
  const output = run('git', ['ls-remote', 'origin', ref]).trim();
  if (!output) return null;
  const line = output.split(/\r?\n/).find(row => row.endsWith(`\t${ref}`));
  const sha = line?.split(/\s+/)[0];
  if (!shaPattern.test(sha || '')) throw new Error(`Could not verify the remote ${ref} ref.`);
  return sha;
}

async function waitForWorkflow({ run, sleep, now, log, repo, workflow, ref, sha, timeoutMs = runTimeoutMs }) {
  const started = now();
  let announced = null;
  for (;;) {
    const output = run('gh', ['run', 'list', '-R', repo, '--workflow', workflow, '--commit', sha,
      '--event', 'push', '--json', runFields, '--limit', '50']);
    const rows = parseJson(output, `GitHub ${workflow} run list`);
    if (!Array.isArray(rows)) throw new Error(`GitHub ${workflow} run list returned an unexpected response.`);
    const matching = rows.filter(row => row.headSha === sha && row.event === 'push' && row.headBranch === ref)
      .sort((a, b) => Number(b.databaseId) - Number(a.databaseId));
    const latest = matching[0];
    if (latest && latest.databaseId !== announced) {
      log(`${workflow} run ${latest.databaseId}: ${latest.url || latest.status}`);
      announced = latest.databaseId;
    }
    if (latest?.status === 'completed') {
      if (latest.conclusion !== 'success') {
        throw new Error(`${workflow} ${latest.url || latest.databaseId} finished with ${latest.conclusion || 'no conclusion'}.`);
      }
      return latest;
    }
    if (now() - started >= timeoutMs) {
      throw new Error(`Timed out waiting for ${workflow} on ${ref} at ${sha}.`);
    }
    await sleep(pollMs);
  }
}

async function releaseGit(bump, options = {}) {
  const cwd = options.cwd || root;
  const run = options.run || ((name, args) => command(name, args, cwd));
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const now = options.now || Date.now;
  const log = options.log || console.log;
  const current = versions(cwd);
  const next = nextVersion(current, bump);
  const tag = `v${next}`;
  const git = (...args) => run('git', args).trim();
  const gh = (...args) => run('gh', args).trim();
  const status = () => run('git', ['status', '--porcelain=v1', '--untracked-files=normal']);

  if (status().trim()) throw new Error('Commit or remove working-tree changes before releasing.');
  if (git('branch', '--show-current') !== 'main') throw new Error('Release from the main branch.');
  const repo = repository(git('remote', 'get-url', 'origin'));
  gh('auth', 'status', '--hostname', 'github.com');
  git('fetch', 'origin', 'main', '--tags');
  const head = git('rev-parse', 'HEAD');
  const base = git('rev-parse', 'refs/remotes/origin/main');
  if (!shaPattern.test(head) || !shaPattern.test(base)) throw new Error('Could not read local and remote commit IDs.');
  try { git('merge-base', '--is-ancestor', base, 'HEAD'); } catch {
    throw new Error('Local main is behind or diverged from origin/main. Sync it before releasing.');
  }
  if (git('tag', '--list', tag) || remoteRef(run, `refs/tags/${tag}`)) throw new Error(`Tag ${tag} already exists.`);

  log(`Preparing ${tag} from ${current}.`);
  run('npm', ['version', bump, '--no-git-tag-version', '--ignore-scripts']);
  if (versions(cwd) !== next) throw new Error('npm did not update both package versions to the expected value.');
  const changed = status().split(/\r?\n/).filter(Boolean)
    .map(row => row.slice(3)).sort();
  if (changed.join(',') !== 'package-lock.json,package.json') {
    throw new Error(`npm changed unexpected files: ${changed.join(', ') || '(none)'}. Review the working tree before retrying.`);
  }
  git('add', '--', 'package.json', 'package-lock.json');
  git('commit', '-m', `Release ${tag}`);
  const releaseCommit = git('rev-parse', 'HEAD');
  if (!shaPattern.test(releaseCommit) || status().trim()) {
    throw new Error('Release commit is missing or the working tree is not clean.');
  }
  log(`Pushing release commit ${releaseCommit}.`);
  git('push', 'origin', 'HEAD:refs/heads/main');
  if (remoteRef(run, 'refs/heads/main') !== releaseCommit) throw new Error('Remote main does not point to the release commit.');

  await waitForWorkflow({ run, sleep, now, log, repo, workflow: 'ci.yml', ref: 'main', sha: releaseCommit,
    timeoutMs: options.timeoutMs });
  if (git('rev-parse', 'HEAD') !== releaseCommit || status().trim() ||
      remoteRef(run, 'refs/heads/main') !== releaseCommit) {
    throw new Error('The release commit or origin/main changed while CI ran. No tag was created.');
  }
  if (git('tag', '--list', tag) || remoteRef(run, `refs/tags/${tag}`)) throw new Error(`Tag ${tag} appeared while CI ran.`);

  git('tag', '-a', tag, releaseCommit, '-m', `Release ${tag}`);
  git('push', 'origin', `refs/tags/${tag}`);
  if (remoteRef(run, `refs/tags/${tag}^{}`) !== releaseCommit) {
    throw new Error(`Remote tag ${tag} does not point to the CI-validated commit.`);
  }
  await waitForWorkflow({ run, sleep, now, log, repo, workflow: 'release.yml', ref: tag, sha: releaseCommit,
    timeoutMs: options.timeoutMs });

  const published = parseJson(gh('release', 'view', tag, '-R', repo, '--json', 'tagName,isDraft,assets,url'),
    `GitHub release ${tag}`);
  const expected = [`zephra-cloudgate-${tag}-linux-amd64.tar.gz`, `zephra-cloudgate-${tag}-windows-amd64.zip`,
    'SHA256SUMS', 'install.sh', 'install.ps1'];
  const assets = new Set(Array.isArray(published.assets) ? published.assets.map(asset => asset.name) : []);
  const missing = expected.filter(name => !assets.has(name));
  if (published.tagName !== tag || published.isDraft !== false || missing.length) {
    throw new Error(`GitHub release ${tag} is not fully published${missing.length ? ': missing ' + missing.join(', ') : '.'}`);
  }
  log(`Published ${tag}: ${published.url || repo}.`);
  return { tag, commit: releaseCommit, url: published.url };
}

if (require.main === module) {
  releaseGit(process.argv[2]).catch(error => {
    console.error(`release:git: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { releaseGit, nextVersion, repository, waitForWorkflow };
