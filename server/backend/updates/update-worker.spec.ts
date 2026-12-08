import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { archiveFor, compareVersions, installedVersion, protectDataPaths, releasePlatform, stableVersion, validateArchiveEntries } from './update-worker';
import { latestPublicRelease } from './updates.service';

test('installed release identity is bound to its package, build ID, and platform', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cloudgate-release-identity-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const commit = 'a'.repeat(40);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  assert.deepEqual(installedVersion(root), { version: '1.2.3', packaged: false });
  mkdirSync(join(root, '.next'));
  writeFileSync(join(root, '.next', 'BUILD_ID'), commit);
  writeFileSync(join(root, 'release.json'), JSON.stringify({ version: '1.2.3', tag: 'v1.2.3', commit, dirty: false, platform: releasePlatform, arch: 'amd64' }));
  assert.equal(installedVersion(root).packaged, true);
  writeFileSync(join(root, '.next', 'BUILD_ID'), 'different-build');
  assert.equal(installedVersion(root).packaged, false);
  assert.ok(compareVersions('1.10.0', '1.9.99') > 0);
  assert.equal(compareVersions('1.10.0', '1.10.0'), 0);
  assert.equal(stableVersion.test('2.0.0-rc.1'), false);
});

test('release paths preserve configuration and data and reject archive links and ambiguous paths', () => {
  const files = ['.next/BUILD_ID', 'scripts/release-runtime.js', 'prisma/migrations/123/migration.sql', 'release.json'];
  validateArchiveEntries(files.join('\n') + '\n', files.map(file => `-rw-r--r-- ${file}`).join('\n') + '\n');
  for (const entry of ['.env', 'data/data.db', 'uploads/old.png', '../package.json', 'scripts/../release.json',
    'prisma/NUL.txt', 'prisma/special:stream', '.next\\BUILD_ID', 'RELEASE.JSON']) {
    assert.throws(() => validateArchiveEntries([...files, entry].join('\n'), '-\n'.repeat(files.length + 1)), /outside the release layout/);
  }
  assert.throws(() => validateArchiveEntries('public/symlink\n', 'lrwx public/symlink -> /elsewhere\n'), /links or special files/);
  const root = join(tmpdir(), 'cloudgate-install');
  protectDataPaths(root, [join(root, 'data', 'cloudgate.db'), join(tmpdir(), 'elsewhere', 'uploads')]);
  assert.throws(() => protectDataPaths(root, [join(root, 'public', 'uploads')]), /persistent location/);
});

test('release discovery uses the public stable release endpoint without authorization or asset URL overrides', async t => {
  const release = { tag_name: 'v1.10.2', draft: false, prerelease: false, published_at: '2026-12-08T08:00:00Z',
    assets: [{ name: archiveFor('1.10.2'), browser_download_url: 'https://elsewhere.invalid' }, { name: 'SHA256SUMS' }] };
  const request = t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    assert.equal(String(input), 'https://api.github.com/repos/paulgeorge92/zephra-cloudgate/releases/latest');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    return Response.json(release);
  });
  assert.deepEqual(await latestPublicRelease(), {
    version: '1.10.2', url: 'https://github.com/paulgeorge92/zephra-cloudgate/releases/tag/v1.10.2',
    publishedAt: release.published_at, assets: new Set([archiveFor('1.10.2'), 'SHA256SUMS']),
  });
  release.prerelease = true;
  await assert.rejects(latestPublicRelease, /stable release/);
  request.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(latestPublicRelease, /HTTP 404/);
});
