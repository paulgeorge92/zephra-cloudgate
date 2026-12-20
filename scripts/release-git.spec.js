/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node test runner. */
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { nextVersion, releaseGit, repository } = require('./release-git');

const first = 'a'.repeat(40);
const second = 'b'.repeat(40);
const run = (id, ref, status = 'completed', conclusion = 'success') => ({
  databaseId: id, headSha: second, headBranch: ref, event: 'push', status, conclusion,
  url: `https://github.com/example/cloudgate/actions/runs/${id}`,
});

function fixture(t, options = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'cloudgate-release-git-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const saveVersion = version => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'cloudgate', version }));
    writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
  };
  saveVersion('1.2.3');
  const calls = [];
  let head = first;
  let remoteMain = first;
  let remoteTag = null;
  let createdTag = false;
  let bumped = false;
  let clock = 0;
  const command = (name, args) => {
    calls.push([name, ...args]);
    const key = `${name} ${args.join(' ')}`;
    if (options.failAt && key.includes(options.failAt)) throw new Error(`Injected failure: ${key}`);
    if (name === 'npm') { saveVersion('1.2.4'); bumped = true; return 'v1.2.4'; }
    if (key === 'git status --porcelain=v1 --untracked-files=normal') {
      return options.dirty ? ' M unrelated.txt' : bumped && head === first ? ' M package.json\n M package-lock.json' : '';
    }
    if (key === 'git branch --show-current') return options.branch || 'main';
    if (key === 'git remote get-url origin') return 'https://github.com/example/cloudgate.git';
    if (key === 'git fetch origin main --tags' || key === 'git merge-base --is-ancestor ' + first + ' HEAD') return '';
    if (key === 'git rev-parse HEAD') return head;
    if (key === 'git rev-parse refs/remotes/origin/main') return first;
    if (key === 'git tag --list v1.2.4') return createdTag ? 'v1.2.4' : '';
    if (key === 'git ls-remote origin refs/heads/main') return `${remoteMain}\trefs/heads/main`;
    if (key === 'git ls-remote origin refs/tags/v1.2.4') return remoteTag ? `${remoteTag}\trefs/tags/v1.2.4` : '';
    if (key === 'git ls-remote origin refs/tags/v1.2.4^{}') return remoteTag ? `${remoteTag}\trefs/tags/v1.2.4^{}` : '';
    if (key === 'git add -- package.json package-lock.json') return '';
    if (key === 'git commit -m Release v1.2.4') { head = second; return ''; }
    if (key === 'git push origin HEAD:refs/heads/main') { remoteMain = second; return ''; }
    if (key === 'git tag -a v1.2.4 ' + second + ' -m Release v1.2.4') { createdTag = true; return ''; }
    if (key === 'git push origin refs/tags/v1.2.4') { remoteTag = second; return ''; }
    if (key === 'gh auth status --hostname github.com') return '';
    if (key.startsWith('gh run list ')) {
      const workflow = args[args.indexOf('--workflow') + 1];
      if (workflow === 'ci.yml' && options.moveRemoteDuringCi) remoteMain = 'c'.repeat(40);
      return JSON.stringify(workflow === 'ci.yml' ? options.ciRuns?.() ?? [run(1, 'main')]
        : options.publishRuns?.() ?? [run(2, 'v1.2.4')]);
    }
    if (key.startsWith('gh release view ')) return JSON.stringify(options.release || {
      tagName: 'v1.2.4', isDraft: false, url: 'https://github.com/example/cloudgate/releases/tag/v1.2.4',
      assets: ['zephra-cloudgate-v1.2.4-linux-amd64.tar.gz', 'zephra-cloudgate-v1.2.4-windows-amd64.zip',
        'SHA256SUMS', 'install.sh', 'install.ps1'].map(name => ({ name })),
    });
    throw new Error(`Unexpected command: ${key}`);
  };
  return { cwd, calls, command, sleep: async ms => { clock += ms; }, now: () => clock, log: () => {} };
}

test('version calculation accepts only stable major, minor, and patch bumps', () => {
  assert.equal(nextVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(nextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(nextVersion('1.2.3', 'patch'), '1.2.4');
  assert.throws(() => nextVersion('1.2.3', 'prerelease'), /Usage/);
  assert.throws(() => nextVersion('1.2.3-beta', 'patch'), /stable/);
  assert.equal(repository('git@github.com:example/cloudgate.git'), 'example/cloudgate');
  assert.throws(() => repository('https://token@github.com/example/cloudgate.git'), /without embedded credentials/);
});

test('release command waits for exact-commit CI, pushes an annotated tag, and verifies publication', async t => {
  let checks = 0;
  const f = fixture(t, { ciRuns: () => ++checks === 1 ? [] : [run(1, 'main')] });
  const result = await releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log });
  assert.deepEqual({ tag: result.tag, commit: result.commit }, { tag: 'v1.2.4', commit: second });
  assert.ok(f.calls.find(call => call.join(' ') === `git tag -a v1.2.4 ${second} -m Release v1.2.4`));
  assert.ok(f.calls.find(call => call.join(' ') === 'git push origin refs/tags/v1.2.4'));
  assert.equal(JSON.parse(readFileSync(path.join(f.cwd, 'package-lock.json'), 'utf8')).version, '1.2.4');
});

test('a failed CI run stops before creating or pushing a tag', async t => {
  const f = fixture(t, { ciRuns: () => [run(1, 'main', 'completed', 'failure')] });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /finished with failure/);
  assert.equal(f.calls.some(call => call[0] === 'git' && call[1] === 'tag' && call[2] === '-a'), false);
});

test('a GitHub API failure stops before tagging', async t => {
  const f = fixture(t, { failAt: 'gh run list ' });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /Injected failure/);
  assert.equal(f.calls.some(call => call[0] === 'git' && call[1] === 'tag' && call[2] === '-a'), false);
});

test('a failed commit push never creates a tag', async t => {
  const f = fixture(t, { failAt: 'git push origin HEAD:refs/heads/main' });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /Injected failure/);
  assert.equal(f.calls.some(call => call[0] === 'git' && call[1] === 'tag' && call[2] === '-a'), false);
});

test('a CI run for the wrong ref cannot authorize a tag', async t => {
  const f = fixture(t, { ciRuns: () => [run(1, 'feature')] });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now,
    log: f.log, timeoutMs: 0 }), /Timed out waiting for ci.yml/);
  assert.equal(f.calls.some(call => call[0] === 'git' && call[1] === 'tag' && call[2] === '-a'), false);
});

test('remote main moving after CI prevents tag creation', async t => {
  const f = fixture(t, { moveRemoteDuringCi: true });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }),
    /origin\/main changed/);
  assert.equal(f.calls.some(call => call[0] === 'git' && call[1] === 'tag' && call[2] === '-a'), false);
});

test('a failed publish run reports failure after the tag push', async t => {
  const f = fixture(t, { publishRuns: () => [run(2, 'v1.2.4', 'completed', 'cancelled')] });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /finished with cancelled/);
  assert.ok(f.calls.some(call => call.join(' ') === 'git push origin refs/tags/v1.2.4'));
});

test('an incomplete GitHub release reports missing assets', async t => {
  const f = fixture(t, { release: { tagName: 'v1.2.4', isDraft: false, assets: [] } });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /missing/);
});

test('a dirty tree stops before version files change or GitHub writes', async t => {
  const f = fixture(t, { dirty: true });
  await assert.rejects(releaseGit('patch', { cwd: f.cwd, run: f.command, sleep: f.sleep, now: f.now, log: f.log }), /working-tree changes/);
  assert.equal(f.calls.some(call => call[0] === 'npm' || call.join(' ').startsWith('git push')), false);
});
