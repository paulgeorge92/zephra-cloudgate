// eslint-disable-next-line @typescript-eslint/no-require-imports -- The npm entry point is CommonJS.
const { spawn, spawnSync } = require('node:child_process');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- The npm entry point is CommonJS.
const path = require('node:path');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- The npm entry point is CommonJS.
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
dotenv.config({ path: [path.join(root, '.env'), path.join(root, '..', '.env')], quiet: true });

const env = {
  ...process.env,
  // Keep Next.js environment loading from changing the database after initialization.
  DATABASE_URL: process.env.DATABASE_URL || 'file:./data/data.db',
  NODE_ENV: 'development',
  TS_NODE_PROJECT: path.join(root, 'tsconfig.server.json'),
  TS_NODE_TRANSPILE_ONLY: 'true',
};

const init = spawnSync(process.execPath, ['scripts/init-sqlite.js'], {
  cwd: root,
  env,
  stdio: 'inherit',
});

if (init.error) {
  console.error('Could not launch the SQLite initializer:', init.error.message);
}
if (init.status !== 0) {
  process.exit(init.status ?? 1);
}

const child = spawn(
  process.execPath,
  [
    '--watch',
    '--watch-path=server',
    '-r',
    './scripts/dev-watch-runtime.js',
    '-r',
    'ts-node/register/transpile-only',
    'server/index.ts',
  ],
  {
    cwd: root,
    env,
    stdio: 'inherit',
  },
);

child.once('error', (error) => {
  console.error('Could not launch the development server:', error.message);
  process.exitCode = 1;
});

child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
