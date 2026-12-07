/* eslint-disable @typescript-eslint/no-require-imports -- Standalone repository hygiene check. */
const { execFileSync } = require('node:child_process');

const revision = process.argv[2];
if (revision && !/^(?:[0-9a-f]{40}\.\.)?HEAD$/.test(revision)) {
  throw new Error('Use HEAD or a full commit SHA followed by ..HEAD.');
}
const gitPaths = args => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
const paths = new Set(gitPaths(['ls-files', '--cached', '-z']));
if (revision) {
  for (const file of gitPaths([
    'log', '--format=', '--name-only', '-z', '--no-renames', '--diff-filter=ACMT', '--diff-merges=first-parent', revision, '--',
  ])) paths.add(file);
}
const unsafe = [...paths].filter(file => {
  const parts = file.toLowerCase().split('/');
  const name = parts.at(-1);
  return file !== '.env.example' && (
    /^\.env(?:[.-]|$)/.test(name) || /\.(?:db|sqlite3?)(?:[-.].*)?$/.test(name) ||
    /\.(?:pem|key|pfx|p12|jks)$/.test(name) || name === 'config.json' ||
    ['data', 'uploads', '.next', 'dist-server', 'node_modules', 'release', 'out'].includes(parts[0])
  );
});
if (unsafe.length) {
  console.error('These runtime or secret files are present in the Git index or push range:');
  for (const file of unsafe) console.error(JSON.stringify(file));
  process.exitCode = 1;
}
