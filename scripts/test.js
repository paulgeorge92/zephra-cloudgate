/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node test runner. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const tests = fs.readdirSync(path.join(root, 'server', 'backend'), { recursive: true })
  .filter(file => file.endsWith('.spec.ts') && file !== 'app.controller.spec.ts')
  .map(file => path.join('server', 'backend', file))
  .concat(fs.readdirSync(__dirname).filter(file => file.endsWith('.spec.js')).map(file => path.join('scripts', file)))
  .sort();

// The original Nest scaffold spec uses Jest. The maintained suites run with Node's test runner.
const run = spawnSync(process.execPath, ['--test', '--require', 'ts-node/register/transpile-only', ...tests], {
  cwd: root, env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.server.json' }, stdio: 'inherit',
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
